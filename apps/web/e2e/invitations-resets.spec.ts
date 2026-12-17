import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { type Page, expect, request, test } from '@playwright/test';
import { seedPassword, typeSecret } from './secrets.js';

// M1-8 journey through Mailpit: a tenant admin invites a new person; the person opens the
// email link, sets a name and password and signs in; then forgets the password, opens the
// reset email and chooses a new one. The real worker sends the emails. Phone screenshots of
// the three new screens are taken with empty fields.

const ORIGIN = 'http://localhost:5173';
const MAILPIT = 'http://127.0.0.1:8025/api/v1';
const API_DIR = resolve(import.meta.dirname, '../../api');
const SCREENS = resolve(import.meta.dirname, '../test-results/screens');
const ADMIN = 'admin@acme.seed.test';
const PHONE = { width: 390, height: 844 };

let worker: ChildProcess | undefined;
const invitee = `playwright-${randomUUID()}@example.test`;
const firstPassword = `first ${randomBytes(6).toString('hex')} words`;
const secondPassword = `second ${randomBytes(6).toString('hex')} words`;

const testEnv = { ...process.env, APP_ENV: 'test', LOCAL_DATABASE: 'machinecare_test' };

test.beforeAll(async () => {
  worker = spawn(process.execPath, ['--env-file-if-exists=../../.env', 'dist/worker.js'], {
    cwd: API_DIR,
    env: testEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((resolveStarted, reject) => {
    const timer = setTimeout(() => reject(new Error('worker did not start')), 30_000);
    worker?.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('auth-email worker started')) {
        clearTimeout(timer);
        resolveStarted();
      }
    });
    worker?.on('exit', (code) => reject(new Error(`worker exited with ${code}`)));
  });
});

test.afterAll(async () => {
  worker?.kill('SIGTERM');
  // End every session the journey made.
  const cleanup = await request.newContext({
    baseURL: ORIGIN,
    extraHTTPHeaders: { origin: ORIGIN },
  });
  for (const [email, password] of [
    [invitee, secondPassword],
    [ADMIN, seedPassword('SEED_USER_PASSWORD')],
  ] as const) {
    const signedIn = await cleanup.post('/api/v1/auth/sign-in', { data: { email, password } });
    if (signedIn.status() !== 200) continue;
    const sessions = (await (await cleanup.get('/api/v1/auth/sessions')).json()) as {
      id: string;
      current: boolean;
    }[];
    for (const s of sessions.filter((x) => !x.current))
      await cleanup.delete(`/api/v1/auth/sessions/${s.id}`);
    await cleanup.post('/api/v1/auth/sign-out');
  }
  await cleanup.dispose();
});

/** The link in the newest email of this subject to this address, waiting for the worker. */
async function linkFromMailpit(to: string, path: string, after = 0): Promise<string> {
  for (let i = 0; i < 60; i++) {
    const search = await fetch(`${MAILPIT}/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const found = (await search.json()) as { messages: { ID: string }[] };
    if (found.messages.length > after) {
      const message = (await (
        await fetch(`${MAILPIT}/message/${found.messages[0]?.ID}`)
      ).json()) as { Text: string };
      const link = new RegExp(`${ORIGIN}${path}#token=[A-Za-z0-9_%-]+`).exec(message.Text)?.[0];
      if (link) return link;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`No ${path} email for the invitee`);
}

async function phoneScreenshot(page: Page, name: string): Promise<void> {
  mkdirSync(SCREENS, { recursive: true });
  await page.setViewportSize(PHONE);
  await page.screenshot({ path: `${SCREENS}/${name}-phone.png`, fullPage: true });
}

test('invite a new person, who joins, signs in, resets the password and signs in again', async ({
  page,
}) => {
  // The admin registers the person (screens come with M1-11) and sends the invitation.
  const created = spawnSync(process.execPath, ['dist/common/db/seed/e2e-invitee.js', invitee], {
    cwd: API_DIR,
    env: testEnv,
    encoding: 'utf8',
  });
  expect(created.status).toBe(0);
  const { membershipId } = JSON.parse(created.stdout.trim().split('\n').pop() ?? '{}') as {
    membershipId: string;
  };
  const admin = await request.newContext({ baseURL: ORIGIN, extraHTTPHeaders: { origin: ORIGIN } });
  expect(
    (
      await admin.post('/api/v1/auth/sign-in', {
        data: { email: ADMIN, password: seedPassword('SEED_USER_PASSWORD') },
      })
    ).status(),
  ).toBe(200);
  expect((await admin.post(`/api/v1/memberships/${membershipId}/invite`)).status()).toBe(202);
  await admin.dispose();

  // The person opens the invitation email.
  const invitation = await linkFromMailpit(invitee, '/accept-invitation');
  await page.goto(invitation);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Join Acme Machines (seed)' }),
  ).toBeVisible();
  expect(page.url()).not.toContain('token='); // removed from the address bar
  await expect(page.getByText(`Invitation for ${invitee}`)).toBeVisible();
  await phoneScreenshot(page, 'accept-invitation');

  await page.getByLabel('Your name').fill('Playwright Person');
  await typeSecret(page.locator('input[name="newPassword"]'), firstPassword);
  await typeSecret(page.locator('input[name="repeatPassword"]'), firstPassword);
  await page.getByRole('button', { name: 'Create my account' }).click();
  await expect(page.getByRole('status')).toContainText('Your account is ready');

  await page.getByLabel('Email address').fill(invitee);
  await typeSecret(page.locator('input[name="password"]'), firstPassword);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Welcome, Playwright Person' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Sign out' }).click();

  // Forgot password.
  await page.goto('/forgot-password');
  await expect(page.getByRole('heading', { level: 1, name: 'Reset your password' })).toBeVisible();
  await phoneScreenshot(page, 'forgot-password');
  await page.getByLabel('Email address').fill(invitee);
  await page.getByRole('button', { name: 'Send the link' }).click();
  await expect(page.getByRole('status')).toContainText('If an account uses that address');

  const resetLink = await linkFromMailpit(invitee, '/reset-password', 1);
  await page.goto(resetLink);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Choose a new password' }),
  ).toBeVisible();
  expect(page.url()).not.toContain('token=');
  await phoneScreenshot(page, 'reset-password');
  await typeSecret(page.locator('input[name="newPassword"]'), secondPassword);
  await typeSecret(page.locator('input[name="repeatPassword"]'), secondPassword);
  await page.getByRole('button', { name: 'Save the new password' }).click();
  await expect(page.getByRole('status')).toContainText('Your password was changed');

  await page.getByLabel('Email address').fill(invitee);
  await typeSecret(page.locator('input[name="password"]'), secondPassword);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Welcome, Playwright Person' }),
  ).toBeVisible();

  // The used reset link no longer works.
  await page.goto(resetLink);
  await typeSecret(page.locator('input[name="newPassword"]'), firstPassword);
  await typeSecret(page.locator('input[name="repeatPassword"]'), firstPassword);
  await page.getByRole('button', { name: 'Save the new password' }).click();
  await expect(page.getByText('This link cannot be used')).toBeVisible();
});

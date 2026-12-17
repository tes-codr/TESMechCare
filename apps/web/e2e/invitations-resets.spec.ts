import { type ChildProcess, spawnSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, request, test } from '@playwright/test';
import { seedPassword, typeSecret } from './secrets.js';
import {
  API_DIR,
  ORIGIN,
  endSessions,
  linkFromMailpit,
  phoneScreenshot,
  startWorker,
  testEnv,
} from './support.js';

// M1-8 journey through Mailpit: a tenant admin invites a new person; the person opens the
// email link, sets a name and password and signs in; then forgets the password, opens the
// reset email and chooses a new one. The real worker sends the emails. Phone screenshots of
// the three new screens are taken with empty fields.

const ADMIN = 'admin@acme.seed.test';

let worker: ChildProcess | undefined;
const invitee = `playwright-${randomUUID()}@example.test`;
const firstPassword = `first ${randomBytes(6).toString('hex')} words`;
const secondPassword = `second ${randomBytes(6).toString('hex')} words`;

test.beforeAll(async () => {
  worker = await startWorker();
});

test.afterAll(async () => {
  worker?.kill('SIGTERM');
  // End every session the journey made.
  await endSessions([
    [invitee, secondPassword],
    [ADMIN, seedPassword('SEED_USER_PASSWORD')],
  ]);
});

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

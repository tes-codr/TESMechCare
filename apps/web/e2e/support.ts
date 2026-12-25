import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { type Page, expect, request } from '@playwright/test';
import { expectAccessible } from './a11y.js';
import { typeSecret } from './secrets.js';

// Shared by the journeys that send email: the real auth-email worker against the test
// database, links read from Mailpit, screenshots, and ending the sessions a journey made.

export const ORIGIN = 'http://localhost:5173';
const MAILPIT = 'http://127.0.0.1:8025/api/v1';
export const API_DIR = resolve(import.meta.dirname, '../../api');
const SCREENS = resolve(import.meta.dirname, '../test-results/screens');
const PHONE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };

export const testEnv = { ...process.env, APP_ENV: 'test', LOCAL_DATABASE: 'machinecare_test' };

/** Starts dist/worker.js and waits until it reports that it runs. */
export async function startWorker(): Promise<ChildProcess> {
  const worker = spawn(process.execPath, ['--env-file-if-exists=../../.env', 'dist/worker.js'], {
    cwd: API_DIR,
    env: testEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise<void>((resolveStarted, reject) => {
    const timer = setTimeout(() => reject(new Error('worker did not start')), 30_000);
    worker.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('auth-email worker started')) {
        clearTimeout(timer);
        resolveStarted();
      }
    });
    worker.on('exit', (code) => reject(new Error(`worker exited with ${code}`)));
  });
  return worker;
}

/** The link in the newest email to this address, waiting for the worker. */
export async function linkFromMailpit(to: string, path: string, after = 0): Promise<string> {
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
  throw new Error(`No ${path} email for ${to}`);
}

export async function phoneScreenshot(page: Page, name: string): Promise<void> {
  mkdirSync(SCREENS, { recursive: true });
  await page.setViewportSize(PHONE);
  // Let the navigation finish collapsing after the size change; capture from the top, so the
  // fixed header is not drawn over the middle of a full-page image.
  await page.evaluate('window.scrollTo(0, 0)');
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${SCREENS}/${name}-phone.png`, fullPage: true });
  await expectAccessible(page);
}

/** Desktop, then phone, of the page as it is now. */
export async function screenshots(page: Page, name: string): Promise<void> {
  mkdirSync(SCREENS, { recursive: true });
  await page.setViewportSize(DESKTOP);
  await page.evaluate('window.scrollTo(0, 0)');
  await page.screenshot({ path: `${SCREENS}/${name}-desktop.png`, fullPage: true });
  await expectAccessible(page);
  await phoneScreenshot(page, name);
  await page.setViewportSize(DESKTOP);
}

/** Signs in through the API and ends every session of these accounts. */
export async function endSessions(accounts: readonly (readonly [string, string])[]): Promise<void> {
  const cleanup = await request.newContext({
    baseURL: ORIGIN,
    extraHTTPHeaders: { origin: ORIGIN },
  });
  for (const [email, password] of accounts) {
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
}

export async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/sign-in');
  await page.getByLabel('Email address').fill(email);
  await typeSecret(page.locator('input[name="password"]'), password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForURL((url) => !url.pathname.startsWith('/sign-in'));
}

/** Adds a person on the real Add person screen (M1-11), which also sends the invitation. */
export async function addPerson(
  page: Page,
  person: { name: string; email: string; role: string; phone?: string; distributor?: string },
): Promise<void> {
  await page.goto('/people/new');
  await expect(page.getByRole('heading', { level: 1, name: 'Add person' })).toBeVisible();
  await page.locator('input[name="name"]').fill(person.name);
  await page.locator('input[name="email"]').fill(person.email);
  await page.locator('select[name="role"]').selectOption({ label: person.role });
  await page.locator('input[name="phone"]').fill(person.phone ?? '');
  if (person.distributor !== undefined) {
    await page.locator('select[name="distributorId"]').selectOption({ label: person.distributor });
  }
  await page.getByRole('button', { name: 'Add and send invitation' }).click();
  await expect(page.getByRole('heading', { level: 1, name: person.name })).toBeVisible();
  await expect(page.getByText(`the invitation was sent to ${person.email}`)).toBeVisible();
}

import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { type Page, expect, request, test } from '@playwright/test';
import { expectAccessible } from './a11y.js';
import { seedPassword, typeSecret } from './secrets.js';

// M1-6 journey: sign in, choose an organisation, sign out another session. Seed user
// consultant@seed.test works for both seed tenants, so they must choose. Screenshots of the
// three screens are saved at phone and desktop width, always with empty password fields.

const CONSULTANT = 'consultant@seed.test';
const ORIGIN = 'http://localhost:5173';
const SCREENS = resolve(import.meta.dirname, '../test-results/screens');
const SIZES = { phone: { width: 390, height: 844 }, desktop: { width: 1280, height: 800 } };

async function screens(page: Page, name: string): Promise<void> {
  mkdirSync(SCREENS, { recursive: true });
  for (const [size, viewport] of Object.entries(SIZES)) {
    await page.setViewportSize(viewport);
    await page.screenshot({ path: `${SCREENS}/${name}-${size}.png`, fullPage: true });
    await expectAccessible(page);
  }
  await page.setViewportSize(SIZES.desktop);
}

/** A second browser elsewhere, signed in through the API, so there is another session to end. */
async function signInElsewhere() {
  const elsewhere = await request.newContext({
    baseURL: ORIGIN,
    extraHTTPHeaders: { origin: ORIGIN },
  });
  const response = await elsewhere.post('/api/v1/auth/sign-in', {
    data: { email: CONSULTANT, password: seedPassword('SEED_USER_PASSWORD') },
  });
  expect(response.status()).toBe(200);
  return elsewhere;
}

// After every test, end every session of the seed user, including ones left by earlier runs,
// so the journeys never leave signed-in sessions behind (Part A 5).
// Accessibility (D-087): no serious or critical issue on the page each test ends on.
test.afterEach(async ({ page }) => {
  await expectAccessible(page);
});

test.afterEach(async () => {
  const cleanup = await request.newContext({
    baseURL: ORIGIN,
    extraHTTPHeaders: { origin: ORIGIN },
  });
  const signedIn = await cleanup.post('/api/v1/auth/sign-in', {
    data: { email: CONSULTANT, password: seedPassword('SEED_USER_PASSWORD') },
  });
  expect(signedIn.status()).toBe(200);
  const list = async () =>
    (await (await cleanup.get('/api/v1/auth/sessions')).json()) as {
      id: string;
      current: boolean;
    }[];
  for (const session of (await list()).filter((s) => !s.current)) {
    expect((await cleanup.delete(`/api/v1/auth/sessions/${session.id}`)).status()).toBe(204);
  }
  expect(await list()).toEqual([expect.objectContaining({ current: true })]);
  expect((await cleanup.post('/api/v1/auth/sign-out')).status()).toBe(204);
  expect((await cleanup.get('/api/v1/auth/me')).status()).toBe(401);
  await cleanup.dispose();
});

test('sign in, choose an organisation, and sign out another session', async ({ page }) => {
  const elsewhere = await signInElsewhere();

  await page.goto('/sign-in');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  await screens(page, 'sign-in');

  // A wrong password shows the one sign-in error and empties the password box.
  await page.getByLabel('Email address').fill(CONSULTANT);
  await typeSecret(page.locator('input[name="password"]'), 'not-the-right-password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'The email address or password is not correct',
  );
  await expect(page.locator('input[name="password"]')).toHaveValue('');

  await typeSecret(page.locator('input[name="password"]'), seedPassword('SEED_USER_PASSWORD'));
  await page.getByRole('button', { name: 'Sign in' }).click();

  await expect(
    page.getByRole('heading', { level: 1, name: 'Choose an organisation' }),
  ).toBeVisible();
  await screens(page, 'choose-organisation');
  await page.getByRole('button', { name: /^Bolt Industries \(seed\)/ }).click();
  await expect(page.getByRole('heading', { level: 1, name: /^Welcome/ })).toBeVisible();
  await expect(page.getByText('Bolt Industries (seed)').first()).toBeVisible();

  await page.goto('/account');
  await expect(page.getByRole('heading', { level: 1, name: 'My account' })).toBeVisible();
  await expect(page.getByText('Use three or four random words.')).toBeVisible();
  const others = page.locator('[data-session="other"]');
  await expect(others.first()).toBeVisible();
  await screens(page, 'my-account');

  const before = await others.count();
  await others.first().getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('status')).toContainText('Signed out');
  await expect(others).toHaveCount(before - 1);

  // The other browser's session has ended; this one still works.
  expect((await elsewhere.get('/api/v1/auth/me')).status()).toBe(401);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: 'My account' })).toBeVisible();
  await elsewhere.dispose();
});

test('a signed-out visitor is sent to sign in', async ({ page }) => {
  await page.goto('/account');
  await expect(page).toHaveURL(/\/sign-in$/);
});

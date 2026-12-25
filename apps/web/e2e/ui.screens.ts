import { expect, test } from '@playwright/test';
import { seedPassword } from './secrets.js';
import { endSessions, screenshots, signIn } from './support.js';

// Design-review screenshots (UI refresh step 1): Sign in, the Machines list and a Machine
// passport, at desktop and phone width. Uses machines the journeys created in the test database.

const ADMIN = 'admin@acme.seed.test';
const label = process.env['SCREENS_LABEL'] ?? 'ui';

test.afterAll(async () => {
  await endSessions([[ADMIN, seedPassword('SEED_USER_PASSWORD')]]);
});

test('screens: sign in, machines, machine passport', async ({ page }) => {
  await page.goto('/sign-in');
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in' })).toBeVisible();
  await screenshots(page, `${label}-sign-in`);

  await signIn(page, ADMIN, seedPassword('SEED_USER_PASSWORD'));

  await page.goto('/machines');
  await expect(page.locator('[data-machine]').first()).toBeVisible();
  await screenshots(page, `${label}-machines`);

  // The readings journey's machine has readings and a timeline; otherwise the first one.
  const withReadings = page.locator('[data-machine^="RD-"]');
  const row =
    (await withReadings.count()) > 0
      ? withReadings.first()
      : page.locator('[data-machine]').first();
  const serial = (await row.getAttribute('data-machine')) ?? '';
  await row.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('heading', { level: 1, name: serial })).toBeVisible();
  await expect(page.locator('[data-event]').first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await screenshots(page, `${label}-machine-passport`);
});

import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { seedPassword } from './secrets.js';
import { endSessions, screenshots, signIn } from './support.js';
import { expectAccessible } from './a11y.js';

// M2-3 journey: the seeded tenant admin opens the catalogue (own brand and operating hours are
// there), adds a model under the own brand, then adds two components to it. Desktop and phone
// screenshots of each catalogue screen.

const ADMIN = 'admin@acme.seed.test';
const OWN_BRAND = 'Acme Machines (seed)';
const suffix = randomBytes(3).toString('hex').toUpperCase();
const modelName = `PX-${suffix}`;

// Accessibility (D-087): no serious or critical issue on the page each test ends on.
test.afterEach(async ({ page }) => {
  await expectAccessible(page);
});

test.afterAll(async () => {
  await endSessions([[ADMIN, seedPassword('SEED_USER_PASSWORD')]]);
});

test('the tenant admin adds a model with two components', async ({ page }) => {
  await signIn(page, ADMIN, seedPassword('SEED_USER_PASSWORD'));
  await page.getByRole('link', { name: 'Catalogue' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Catalogue' })).toBeVisible();

  await page.getByRole('button', { name: 'Manufacturers' }).click();
  await expect(page.locator(`[data-manufacturer="${OWN_BRAND}"]`)).toContainText('Own brand');
  await screenshots(page, 'catalogue-manufacturers');
  await page.getByRole('button', { name: 'Readings' }).click();
  await expect(page.locator('[data-parameter="operating_hours"]')).toContainText('Only goes up');
  await screenshots(page, 'catalogue-readings');

  await page.getByRole('button', { name: 'Models' }).click();
  await page
    .locator('select[name="manufacturerId"]')
    .selectOption({ label: `${OWN_BRAND} (own brand)` });
  await page.locator('input[name="family"]').fill('Packaging');
  await page.locator('input[name="model"]').fill(modelName);
  await page.locator('input[name="variant"]').fill('Mk II');
  await screenshots(page, 'catalogue-models');
  await page.getByRole('button', { name: 'Add model' }).click();

  const title = `Packaging ${modelName} Mk II`;
  await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
  for (const component of ['Main motor', 'Gearbox']) {
    await page.locator('input[name="component"]').fill(component);
    await page.getByRole('button', { name: 'Add component' }).click();
    await expect(page.locator(`[data-component="${component}"]`)).toBeVisible();
  }
  await expect(page.getByRole('button', { name: 'Add component' })).toBeEnabled();
  await screenshots(page, 'catalogue-model');

  await page.getByRole('button', { name: 'Catalogue' }).click();
  await expect(page.locator(`[data-model="${title}"]`)).toContainText('0 machines');
});

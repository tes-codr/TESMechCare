import { randomBytes } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';
import { seedPassword } from './secrets.js';
import { endSessions, screenshots, signIn } from './support.js';
import { expectAccessible } from './a11y.js';

// M2-4 journey: staff add a customer with two sites and a contact; a distributor admin adds a
// customer of their own and sees only theirs. Desktop and phone screenshots of each screen.

const ADMIN = 'admin@acme.seed.test';
const DIST_ADMIN = 'dist-admin@acme.seed.test';
const suffix = randomBytes(3).toString('hex').toUpperCase();
const staffCustomer = `Sahyadri Packaging ${suffix}`;
const distCustomer = `Godavari Agro ${suffix}`;

// Accessibility (D-087): no serious or critical issue on the page each test ends on.
test.afterEach(async ({ page }) => {
  await expectAccessible(page);
});

test.afterAll(async () => {
  await endSessions([
    [ADMIN, seedPassword('SEED_USER_PASSWORD')],
    [DIST_ADMIN, seedPassword('SEED_USER_PASSWORD')],
  ]);
});

async function openList(page: Page, search: string) {
  await page.getByRole('link', { name: 'Customers' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Customers' })).toBeVisible();
  const reloaded = page.waitForResponse(
    (r) => r.url().includes('/api/v1/customers?') && r.url().includes('search='),
  );
  await page.getByLabel('Search').fill(search);
  await reloaded;
}

test('staff add a customer with two sites and a contact; a distributor admin adds their own', async ({
  page,
}) => {
  await signIn(page, ADMIN, seedPassword('SEED_USER_PASSWORD'));
  await page.getByRole('link', { name: 'Customers' }).click();
  await page.getByRole('button', { name: 'Add customer' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Add customer' })).toBeVisible();
  await page.locator('input[name="legalName"]').fill(`${staffCustomer} Pvt Ltd`);
  await page.locator('input[name="displayName"]').fill(staffCustomer);
  await page.locator('input[name="taxId"]').fill('27AAACS1234F1Z5');
  await page.locator('input[name="city"]').fill('Pune');
  await page.locator('input[name="site-0-name"]').fill('Chakan Plant');
  await page.locator('input[name="site-0-city"]').fill('Pune');
  await page.getByRole('button', { name: 'Add another site' }).click();
  await page.locator('input[name="site-1-name"]').fill('Ranjangaon Unit');
  await page.getByRole('button', { name: 'Add a contact' }).click();
  await page.locator('input[name="contact-0-name"]').fill('Meera Kulkarni');
  await page.locator('input[name="contact-0-phone"]').fill('+91 98000 00001');
  await page.locator('select[name="contact-0-site"]').selectOption({ label: 'Chakan Plant' });
  await page.getByLabel('Agreed to receive service messages').check();
  await screenshots(page, 'customers-add');
  await page.getByRole('button', { name: 'Add customer', exact: true }).click();

  await expect(page.getByRole('heading', { level: 1, name: staffCustomer })).toBeVisible();
  await expect(page.locator('[data-site="Chakan Plant"]')).toBeVisible();
  await expect(page.locator('[data-site="Ranjangaon Unit"]')).toBeVisible();
  await expect(page.locator('[data-contact="Meera Kulkarni"]')).toContainText('Agreed to messages');
  await page.locator('select[name="relKind"]').selectOption({ label: 'Dealer' });
  await page.locator('select[name="relTarget"]').selectOption({ label: 'Acme North Distributors' });
  await page.getByRole('button', { name: 'Add relationship' }).click();
  await expect(page.getByText('Dealer: Acme North Distributors')).toBeVisible();
  await screenshots(page, 'customers-customer');
  await page.getByRole('button', { name: 'Sign out' }).click();

  // A distributor admin adds a customer of their own, and sees only theirs.
  await signIn(page, DIST_ADMIN, seedPassword('SEED_USER_PASSWORD'));
  await page.getByRole('link', { name: 'Customers' }).click();
  await page.getByRole('button', { name: 'Add customer' }).click();
  await page.locator('input[name="legalName"]').fill(distCustomer);
  await page.locator('input[name="site-0-name"]').fill('Main Factory');
  await page.getByRole('button', { name: 'Add customer', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: distCustomer })).toBeVisible();
  await openList(page, suffix);
  await expect(page.locator(`[data-customer="${distCustomer}"]`)).toBeVisible();
  await expect(page.locator(`[data-customer="${staffCustomer} Pvt Ltd"]`)).toHaveCount(0);
  await screenshots(page, 'customers-list-distributor');
  await page.getByRole('button', { name: 'Sign out' }).click();

  // Staff see both, with who added the distributor's.
  await signIn(page, ADMIN, seedPassword('SEED_USER_PASSWORD'));
  await openList(page, suffix);
  await expect(page.locator(`[data-customer="${distCustomer}"]`)).toContainText(
    'Added by Acme North Distributors',
  );
  await expect(page.locator(`[data-customer="${staffCustomer} Pvt Ltd"]`)).toContainText('2 sites');
  await screenshots(page, 'customers-list');
});

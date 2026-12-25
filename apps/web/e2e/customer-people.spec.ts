import { randomBytes, randomUUID } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';
import { seedPassword } from './secrets.js';
import { ORIGIN, endSessions, screenshots, signIn } from './support.js';
import { expectAccessible } from './a11y.js';

// M2-11 journey: the tenant admin registers a customer administrator limited to one site,
// sees the site-limit warning, and the invitation is refused until the customer portal.

const ADMIN = 'admin@acme.seed.test';
const suffix = randomBytes(3).toString('hex').toUpperCase();
const CUSTOMER = `Narmada Foods ${suffix}`;

// Accessibility (D-087): no serious or critical issue on the page each test ends on.
test.afterEach(async ({ page }) => {
  await expectAccessible(page);
});

test.afterAll(async () => {
  await endSessions([[ADMIN, seedPassword('SEED_USER_PASSWORD')]]);
});

async function call(page: Page, method: 'POST', path: string, data: unknown) {
  const response = await page.request.fetch(`/api/v1${path}`, {
    method,
    headers: { origin: ORIGIN },
    data,
  });
  expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
}

test('the tenant admin registers a customer admin with site limits; inviting waits for the portal', async ({
  page,
}) => {
  await signIn(page, ADMIN, seedPassword('SEED_USER_PASSWORD'));
  const customer = randomUUID();
  await call(page, 'POST', '/customers', {
    id: customer,
    legalName: `${CUSTOMER} Pvt Ltd`,
    displayName: CUSTOMER,
    sites: [
      { id: randomUUID(), name: 'Indore Unit' },
      { id: randomUUID(), name: 'Dewas Unit' },
    ],
  });
  await page.goto(`/customers/${customer}`);
  const form = page.locator('form[aria-label="Register a person"]');
  await form.locator('input[name="personName"]').fill('Kavita Rao');
  await form
    .locator('input[name="personEmail"]')
    .fill(`kavita.${suffix.toLowerCase()}@example.test`);
  await form.getByLabel('Indore Unit').check();
  await expect(
    form.getByText('will see only the machines the customer owns at these sites'),
  ).toBeVisible();
  await screenshots(page, 'customer-people-register');
  await form.getByRole('button', { name: 'Register person' }).click();
  const row = page.locator('[data-customer-person="Kavita Rao"]');
  await expect(row).toContainText('Customer administrator');
  await expect(row).toContainText('Sites: Indore Unit');
  await expect(row).toContainText('Approves estimates');
  await row.getByRole('button', { name: 'Invite' }).click();
  await expect(page.getByText('Customer sign-in arrives with the customer portal')).toBeVisible();
  await screenshots(page, 'customer-people-list');
});

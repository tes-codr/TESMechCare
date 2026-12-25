import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { seedPassword, typeSecret } from './secrets.js';
import { endSessions, linkFromMailpit, screenshots, signIn, startWorker } from './support.js';
import { expectAccessible } from './a11y.js';

// M1-10 journey: the seeded TES admin creates a tenant with its modules and first
// administrator; the first administrator receives the invitation through Mailpit, joins, and
// opens Company profile, Organisation settings and Modules. Desktop and phone screenshots of
// every new screen.

const TES_ADMIN = 'tes-admin@machinecare.seed.test';
const suffix = randomBytes(3).toString('hex');
const tenantName = `Playwright Tenant ${suffix}`;
const firstAdmin = `first-admin-${randomUUID()}@example.test`;
const firstAdminPassword = `admin ${randomBytes(6).toString('hex')} words`;

let worker: ChildProcess | undefined;

// Accessibility (D-087): no serious or critical issue on the page each test ends on.
test.afterEach(async ({ page }) => {
  await expectAccessible(page);
});

test.beforeAll(async () => {
  worker = await startWorker();
});

test.afterAll(async () => {
  worker?.kill('SIGTERM');
  await endSessions([
    [firstAdmin, firstAdminPassword],
    [TES_ADMIN, seedPassword('SEED_TES_ADMIN_PASSWORD')],
  ]);
});

test('the TES admin creates a tenant and its first administrator joins through the emailed invitation', async ({
  page,
}) => {
  await signIn(page, TES_ADMIN, seedPassword('SEED_TES_ADMIN_PASSWORD'));
  await expect(page.getByRole('heading', { level: 1, name: 'Tenants' })).toBeVisible();
  await screenshots(page, 'tes-tenants');

  await page.getByRole('button', { name: 'Create tenant' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Create tenant' })).toBeVisible();
  await screenshots(page, 'tes-create-tenant');
  await page.locator('input[name="name"]').fill(tenantName);
  await page.getByLabel('Service Management').check();
  await expect(page.getByLabel('Machine Registry')).toBeChecked(); // turned on with Service
  await page.locator('input[name="adminName"]').fill('Priya First');
  await page.locator('input[name="adminEmail"]').fill(firstAdmin);
  await page.getByLabel('Mobile phone').fill('+91 98765 43210');
  // A double click still creates one tenant: the form sends the same tenant ID.
  await page.getByRole('button', { name: 'Create tenant and send invitation' }).dblclick();

  await expect(page.getByRole('heading', { level: 1, name: tenantName })).toBeVisible();
  await expect(page.getByRole('status').first()).toContainText(
    `The invitation was sent to ${firstAdmin}`,
  );
  await expect(page.locator('[data-module="SERVICE"]')).toContainText('Active');
  await screenshots(page, 'tes-tenant-detail');

  // Module rules on the screen: Registry cannot go off while Service is on.
  await page.locator('[data-module="REGISTRY"]').getByRole('button', { name: 'Turn off' }).click();
  await expect(page.getByRole('alert')).toContainText('Service Management depends on');

  await page.goto('/platform/tenants');
  const searched = page.waitForResponse(
    (r) => r.url().includes('/api/v1/platform/tenants?') && r.url().includes('search='),
  );
  await page.getByLabel('Search').fill(tenantName);
  await searched;
  await expect(page.locator(`[data-tenant="${tenantName}"]`)).toHaveCount(1);
  await page.goto('/platform/settings');
  await expect(page.getByRole('heading', { level: 1, name: 'Platform settings' })).toBeVisible();
  await screenshots(page, 'tes-platform-settings');
  await page.getByRole('button', { name: 'Sign out' }).click();

  // The first administrator opens the invitation email and joins.
  const invitation = await linkFromMailpit(firstAdmin, '/accept-invitation');
  await page.goto(invitation);
  await expect(page.getByRole('heading', { level: 1, name: `Join ${tenantName}` })).toBeVisible();
  await page.getByLabel('Your name').fill('Priya First');
  await typeSecret(page.locator('input[name="newPassword"]'), firstAdminPassword);
  await typeSecret(page.locator('input[name="repeatPassword"]'), firstAdminPassword);
  await page.getByRole('button', { name: 'Create my account' }).click();
  await expect(page.getByRole('status')).toContainText('Your account is ready');

  await signIn(page, firstAdmin, firstAdminPassword);
  await expect(page.getByRole('heading', { level: 1, name: 'Welcome, Priya First' })).toBeVisible();

  await page.getByRole('link', { name: 'Company profile' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Company profile' })).toBeVisible();
  await page.getByLabel('City').fill('Pune');
  await page.getByRole('button', { name: 'Save profile' }).click();
  await expect(page.getByRole('status').first()).toContainText('Company profile saved');
  await screenshots(page, 'tenant-company-profile');

  await page.getByRole('link', { name: 'Organisation settings' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Organisation settings' }),
  ).toBeVisible();
  await page.getByLabel('Invitation links work for (days)').fill('15');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Enter a whole number of days from 1 to 14')).toBeVisible();
  await page.getByLabel('Invitation links work for (days)').fill('10');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByRole('status').first()).toContainText('Settings saved');
  await screenshots(page, 'tenant-organisation-settings');

  await page.getByRole('link', { name: 'Modules' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Modules' })).toBeVisible();
  await expect(page.locator('[data-module="SERVICE"]')).toContainText('Active');
  await expect(page.getByRole('button', { name: /Turn (on|off)/ })).toHaveCount(0);
  await screenshots(page, 'tenant-modules');
});

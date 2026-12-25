import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { seedPassword } from './secrets.js';
import { endSessions, screenshots, signIn } from './support.js';
import { expectAccessible } from './a11y.js';

// M1-12 journey: the seeded TES admin opens the platform audit, then reads the Acme tenant's
// audit log with a reason; the Acme tenant admin then sees that read, with the reason, in
// their own audit log. Desktop and phone screenshots of each audit screen.

const ADMIN = 'admin@acme.seed.test';
const TES_ADMIN = 'tes-admin@machinecare.seed.test';
const TENANT = 'Acme Machines (seed)';
const reason = `Support case ${randomBytes(3).toString('hex')}`;

// Accessibility (D-087): no serious or critical issue on the page each test ends on.
test.afterEach(async ({ page }) => {
  await expectAccessible(page);
});

test.afterAll(async () => {
  await endSessions([
    [ADMIN, seedPassword('SEED_USER_PASSWORD')],
    [TES_ADMIN, seedPassword('SEED_TES_ADMIN_PASSWORD')],
  ]);
});

test('a TES admin reads a tenant’s audit with a reason, and the tenant admin sees that read', async ({
  page,
}) => {
  await signIn(page, TES_ADMIN, seedPassword('SEED_TES_ADMIN_PASSWORD'));
  await page.getByRole('link', { name: 'Platform audit' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Platform audit' })).toBeVisible();
  await expect(page.locator('[data-action="auth.sign_in"]').first()).toContainText('Signed in');
  await screenshots(page, 'audit-platform');

  await page.getByRole('button', { name: 'An organisation’s log' }).click();
  await page.locator('select[name="tenantId"]').selectOption({ label: TENANT });
  await page.getByRole('button', { name: 'Read audit log' }).click();
  await expect(page.getByText('Give a reason, such as the support case number')).toBeVisible();
  await page.locator('textarea[name="reason"]').fill(reason);
  await page.getByRole('button', { name: 'Read audit log' }).click();
  await expect(
    page.getByText(`${TENANT}: this read was recorded in its audit log with your reason.`),
  ).toBeVisible();
  await expect(page.locator('[data-action="audit.read"]').first()).toContainText(reason);
  await screenshots(page, 'audit-platform-tenant-read');
  await page.getByRole('button', { name: 'Sign out' }).click();

  await signIn(page, ADMIN, seedPassword('SEED_USER_PASSWORD'));
  await page.getByRole('link', { name: 'Audit log' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
  await page.locator('select[name="action"]').selectOption({ label: 'TES read this audit log' });
  const read = page.locator('[data-action="audit.read"]').filter({ hasText: reason });
  await expect(read).toContainText('TES admin');
  await expect(read).toContainText(`Reason: ${reason}`);
  await expect(page.getByText(/Times are shown in /)).toBeVisible();
  const reloaded = page.waitForResponse(
    (r) => r.url().includes('/api/v1/audit?') && !r.url().includes('action='),
  );
  await page.locator('select[name="action"]').selectOption({ label: 'Any action' });
  await reloaded;
  await expect(page.locator('[data-action]').first()).toBeVisible();
  await screenshots(page, 'audit-tenant');
});

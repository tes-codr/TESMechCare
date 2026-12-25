import { randomBytes, randomUUID } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';
import { seedPassword } from './secrets.js';
import { ORIGIN, endSessions, screenshots, signIn } from './support.js';
import { expectAccessible } from './a11y.js';

// M2-8 journey: staff record operating hours on a machine; a lower value waits for review;
// a service manager accepts it; the timeline shows each step with names. Engineers have no
// machines until work orders (M3), so the tenant admin records the readings here. The model,
// customer and machine are made through the API in the signed-in session.

const ADMIN = 'admin@acme.seed.test';
const SERVICE = 'service@acme.seed.test';
const suffix = randomBytes(3).toString('hex').toUpperCase();
const SERIAL = `RD-${suffix}`;

// Accessibility (D-087): no serious or critical issue on the page each test ends on.
test.afterEach(async ({ page }) => {
  await expectAccessible(page);
});

test.afterAll(async () => {
  await endSessions([
    [ADMIN, seedPassword('SEED_USER_PASSWORD')],
    [SERVICE, seedPassword('SEED_USER_PASSWORD')],
  ]);
});

async function call(page: Page, method: 'GET' | 'POST', path: string, data?: unknown) {
  const response = await page.request.fetch(`/api/v1${path}`, {
    method,
    headers: { origin: ORIGIN },
    ...(data !== undefined && { data }),
  });
  expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
  return response.json() as Promise<unknown>;
}

/** A value for the "Read at" field: `hours` hours ago, in the company's time zone (IST). */
function localTime(hoursAgo: number): string {
  return new Date(Date.now() - hoursAgo * 3_600_000 + 5.5 * 3_600_000).toISOString().slice(0, 16);
}

async function record(page: Page, value: string, hoursAgo: number) {
  const form = page.locator('form[aria-label="Record a reading"]');
  await form.locator('input[name="value"]').fill(value);
  await form.locator('input[name="observedAt"]').fill(localTime(hoursAgo));
  await form.getByRole('button', { name: 'Save reading' }).click();
}

test('staff record hours, a lower value waits for review, a service manager accepts it', async ({
  page,
  browser,
}) => {
  await signIn(page, ADMIN, seedPassword('SEED_USER_PASSWORD'));
  const makers = (await call(page, 'GET', '/manufacturers')) as {
    id: string;
    is_own_brand: boolean;
  }[];
  const model = randomUUID();
  await call(page, 'POST', '/models', {
    id: model,
    manufacturerId: makers.find((m) => m.is_own_brand)?.id,
    model: `RM-${suffix}`,
  });
  const customer = randomUUID();
  const site = randomUUID();
  await call(page, 'POST', '/customers', {
    id: customer,
    legalName: `Kaveri Plastics ${suffix} Pvt Ltd`,
    sites: [{ id: site, name: 'Hosur Plant' }],
  });
  const machine = randomUUID();
  await call(page, 'POST', '/machines', {
    id: machine,
    modelId: model,
    serial: SERIAL,
    customerId: customer,
    siteId: site,
  });

  await page.goto(`/machines/${machine}`);
  await expect(page.getByRole('heading', { level: 1, name: SERIAL })).toBeVisible();
  await expect(page.getByLabel('Value (h)')).toBeVisible();
  await record(page, '1250', 24);
  await expect(page.getByText('Reading saved.', { exact: true })).toBeVisible();
  await record(page, '1180', 1);
  await expect(page.getByText(/someone else reviews it before it is used/)).toBeVisible();
  await expect(page.locator('[data-reading="1180"] [data-status="pending_review"]')).toBeVisible();
  await screenshots(page, 'readings-panel');

  // The service manager reviews it.
  const managerContext = await browser.newContext();
  const manager = await managerContext.newPage();
  await signIn(manager, SERVICE, seedPassword('SEED_USER_PASSWORD'));
  await manager.getByRole('link', { name: 'Readings to review' }).click();
  await expect(
    manager.getByRole('heading', { level: 1, name: 'Readings to review' }),
  ).toBeVisible();
  const row = manager.locator(`[data-review-reading="${SERIAL} 1180"]`);
  await expect(row).toBeVisible();
  await screenshots(manager, 'readings-review');
  await row.getByRole('button', { name: 'Accept' }).click();
  await expect(manager.getByText('Operating hours 1,180 h accepted.')).toBeVisible();
  await managerContext.close();

  // The admin's own pending reading would not have been theirs to review; the timeline shows it all.
  await page.reload();
  await expect(page.locator('[data-reading="1180"] [data-status="accepted"]')).toBeVisible();
  const timeline = page.locator('[data-event]');
  await expect(timeline.first()).toHaveAttribute('data-event', 'reading.accepted');
  await expect(page.locator('[data-event="reading.accepted"]')).toContainText(
    'Acme Service Manager',
  );
  await page.locator('[data-event]').first().scrollIntoViewIfNeeded();
  await screenshots(page, 'readings-timeline');
});

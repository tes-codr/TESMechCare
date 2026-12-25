import { randomBytes, randomUUID } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';
import { seedPassword } from './secrets.js';
import { ORIGIN, endSessions, screenshots, signIn } from './support.js';
import { expectAccessible } from './a11y.js';

// M2-6 journey: staff register a machine; a distributor admin registers one, which waits for
// approval, and staff approve it. The model and customers it needs are made through the API in
// the signed-in session (the catalogue and customer journeys cover their screens). Desktop and
// phone screenshots of each machine screen.

const ADMIN = 'admin@acme.seed.test';
const DIST_ADMIN = 'dist-admin@acme.seed.test';
const suffix = randomBytes(3).toString('hex').toUpperCase();
const MODEL = `MX-${suffix}`;
const STAFF_SERIAL = `MC-${suffix}-01`;
const DIST_SERIAL = `MC-${suffix}-02`;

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

/** A call to the API with the page's session cookie, as the web app makes it. */
async function call(page: Page, method: 'GET' | 'POST', path: string, data?: unknown) {
  const response = await page.request.fetch(`/api/v1${path}`, {
    method,
    headers: { origin: ORIGIN },
    ...(data !== undefined && { data }),
  });
  expect(response.ok(), `${method} ${path}: ${response.status()}`).toBe(true);
  return response.json() as Promise<unknown>;
}

async function addCustomer(page: Page, name: string) {
  await call(page, 'POST', '/customers', {
    id: randomUUID(),
    legalName: `${name} Pvt Ltd`,
    displayName: name,
    sites: [{ id: randomUUID(), name: 'Chakan Plant' }],
  });
}

async function registerThroughForm(page: Page, customer: string, serial: string, shot?: string) {
  await page.getByRole('link', { name: 'Machines', exact: true }).click();
  await page.getByRole('button', { name: 'Register machine' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Register machine' })).toBeVisible();
  await page
    .locator('select[name="modelId"]')
    .selectOption({ label: `${MODEL} · Acme Machines (seed)` });
  await expect(page.locator('input[name="componentSerial-0"]')).toBeVisible();
  await page.locator('input[name="componentSerial-0"]').fill(`SP-${suffix}`);
  await page.locator('input[name="serial"]').fill(serial);
  const found = page.waitForResponse(
    (r) => r.url().includes('/api/v1/customers?') && r.url().includes('search='),
  );
  await page.locator('input[name="findCustomer"]').fill(customer);
  await found;
  await page.locator('select[name="customerId"]').selectOption({ label: customer });
  await expect(page.locator('select[name="siteId"]')).toHaveValue(/[0-9a-f-]{36}/);
  await page.locator('input[name="configName-0"]').fill('Firmware');
  await page.locator('input[name="configValue-0"]').fill('4.2.1');
  if (shot !== undefined) await screenshots(page, shot);
  await page.getByRole('button', { name: 'Register machine' }).click();
  await expect(page.getByRole('heading', { level: 1, name: serial })).toBeVisible();
}

test('staff register a machine; a distributor admin registers one and staff approve it', async ({
  page,
  browser,
}) => {
  await signIn(page, ADMIN, seedPassword('SEED_USER_PASSWORD'));
  const makers = (await call(page, 'GET', '/manufacturers')) as {
    id: string;
    is_own_brand: boolean;
  }[];
  const own = makers.find((m) => m.is_own_brand);
  if (!own) throw new Error('no own brand');
  const model = randomUUID();
  await call(page, 'POST', '/models', { id: model, manufacturerId: own.id, model: MODEL });
  await call(page, 'POST', `/models/${model}/components`, { id: randomUUID(), name: 'Spindle' });
  const staffCustomer = `Sahyadri Packaging ${suffix}`;
  await addCustomer(page, staffCustomer);

  // Staff register a machine: approved at once.
  await registerThroughForm(page, staffCustomer, STAFF_SERIAL, 'machines-register');
  await expect(page.getByText('Machine registered.')).toBeVisible();
  await expect(page.locator('[data-status="registered"]')).toBeVisible();
  await expect(page.getByText('Firmware', { exact: true })).toBeVisible();
  await expect(page.locator('[data-component="Spindle"]')).toContainText(`SP-${suffix}`);
  await screenshots(page, 'machines-passport');

  await page.getByRole('link', { name: 'Machines', exact: true }).click();
  const searched = page.waitForResponse(
    (r) => r.url().includes('/api/v1/machines?') && r.url().includes('search='),
  );
  await page.getByLabel('Search').fill(STAFF_SERIAL.toLowerCase().replace(/-/g, ' -'));
  await searched;
  await expect(page.locator(`[data-machine="${STAFF_SERIAL}"]`)).toBeVisible();
  await screenshots(page, 'machines-list');

  // A distributor admin registers a machine for their own customer: it waits for approval.
  const distContext = await browser.newContext();
  const dist = await distContext.newPage();
  await signIn(dist, DIST_ADMIN, seedPassword('SEED_USER_PASSWORD'));
  const distCustomer = `Godavari Agro ${suffix}`;
  await addCustomer(dist, distCustomer);
  await registerThroughForm(dist, distCustomer, DIST_SERIAL);
  await expect(dist.locator('[data-status="pending"]')).toBeVisible();
  await expect(
    dist.getByText('Waiting for the manufacturer’s approval.', { exact: false }),
  ).toBeVisible();
  await screenshots(dist, 'machines-passport-pending');
  await distContext.close();

  // Staff approve it from the approvals list.
  await page.getByRole('link', { name: 'Approvals' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Machines waiting for approval' }),
  ).toBeVisible();
  const row = page.locator(`[data-machine="${DIST_SERIAL}"]`);
  await expect(row).toBeVisible();
  await screenshots(page, 'machines-approvals');
  await row.getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('heading', { level: 1, name: DIST_SERIAL })).toBeVisible();
  await expect(
    page.getByText('Registered by Acme North Distributors', { exact: false }),
  ).toBeVisible();
  await screenshots(page, 'machines-approve');
  await page.getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByText('Machine approved.')).toBeVisible();
  await expect(page.locator('[data-status="registered"]')).toBeVisible();
});

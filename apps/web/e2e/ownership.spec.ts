import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';
import { seedPassword } from './secrets.js';
import { API_DIR, ORIGIN, endSessions, screenshots, signIn, testEnv } from './support.js';
import { expectAccessible } from './a11y.js';

// M2-7 journey: staff transfer a machine to a new owner at a later date; the hourly ownership
// job runs (the local command, with its time set to just after 00:00 tenant time on that date);
// the passport shows the new owner and the history. The model, customers and machine are made
// through the API in the signed-in session (other journeys cover those screens). Desktop and
// phone screenshots of the ownership screens.

const ADMIN = 'admin@acme.seed.test';
const suffix = randomBytes(3).toString('hex').toUpperCase();
const SERIAL = `OW-${suffix}`;
const NEW_OWNER = `Godavari Agro ${suffix}`;

// Accessibility (D-087): no serious or critical issue on the page each test ends on.
test.afterEach(async ({ page }) => {
  await expectAccessible(page);
});

test.afterAll(async () => {
  await endSessions([[ADMIN, seedPassword('SEED_USER_PASSWORD')]]);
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

async function customer(page: Page, name: string): Promise<{ id: string; site: string }> {
  const id = randomUUID();
  const site = randomUUID();
  await call(page, 'POST', '/customers', {
    id,
    legalName: `${name} Pvt Ltd`,
    displayName: name,
    sites: [{ id: site, name: 'Main Plant' }],
  });
  return { id, site };
}

test('staff transfer a machine to a new owner at a later date, then the job applies it', async ({
  page,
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
    model: `OM-${suffix}`,
  });
  const owner = await customer(page, `Sahyadri Packaging ${suffix}`);
  await customer(page, NEW_OWNER);
  const machine = randomUUID();
  await call(page, 'POST', '/machines', {
    id: machine,
    modelId: model,
    serial: SERIAL,
    customerId: owner.id,
    siteId: owner.site,
  });

  await page.goto(`/machines/${machine}`);
  await expect(page.getByRole('heading', { level: 1, name: SERIAL })).toBeVisible();
  await page.getByRole('button', { name: 'Transfer', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Transfer to a new owner' })).toBeVisible();
  const found = page.waitForResponse(
    (r) => r.url().includes('/api/v1/customers?') && r.url().includes('search='),
  );
  await page.locator('input[name="findOwner"]').fill(NEW_OWNER);
  await found;
  await page.locator('select[name="toCustomerId"]').selectOption({ label: NEW_OWNER });
  await expect(page.locator('select[name="toSiteId"]')).toHaveValue(/[0-9a-f-]{36}/);
  await page.locator('select[name="when"]').selectOption({ label: 'On a later date' });
  const date = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
  await page.locator('input[name="effectiveDate"]').fill(date);
  await page
    .locator('form[aria-label="Transfer to a new owner"] input[name="reason"]')
    .fill('Sold to Godavari Agro');
  await screenshots(page, 'ownership-transfer');
  await page.getByRole('button', { name: 'Schedule transfer' }).click();
  await expect(page.getByText(/^Transfer scheduled for/)).toBeVisible();
  await expect(page.getByText(/^Waiting until/)).toBeVisible();
  await screenshots(page, 'ownership-waiting');

  // The hourly job, one minute after 00:00 on that date in the tenant's time zone (IST).
  const output = execFileSync(
    'node',
    [
      'dist/modules/machines/run-ownership-job.js',
      'machinecare_test',
      '--now',
      `${date}T00:01:00+05:30`,
    ],
    { cwd: API_DIR, env: testEnv, encoding: 'utf8' },
  );
  expect(output).toContain('"applied":');

  await page.reload();
  await expect(page.getByRole('heading', { level: 1, name: SERIAL })).toBeVisible();
  await expect(page.locator('[data-change="owner"]').first()).toContainText(NEW_OWNER);
  await expect(
    page.locator('[data-change="owner"] [data-status="change_applied"]').first(),
  ).toBeVisible();
  await screenshots(page, 'ownership-applied');

  // The retire form says what happens before anything is done.
  await page.getByRole('button', { name: 'Retire' }).click();
  await expect(page.getByRole('heading', { name: 'Retire this machine' })).toBeVisible();
  await screenshots(page, 'ownership-retire');
  await page.getByRole('button', { name: 'Cancel' }).click();

  await page.goto('/machines/changes-to-review');
  await expect(page.getByRole('heading', { level: 1, name: 'Changes to review' })).toBeVisible();
  await screenshots(page, 'ownership-review');
});

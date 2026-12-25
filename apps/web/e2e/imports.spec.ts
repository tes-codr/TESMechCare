import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';
import { seedPassword } from './secrets.js';
import { ORIGIN, endSessions, screenshots, signIn, startWorker } from './support.js';
import { expectAccessible } from './a11y.js';

// M2-10 journey: staff import the plan's sample customer file (checked by the worker, then
// committed), then a machines file with a deliberate error, fix it and commit; export buttons.
// Names carry a suffix so the journey can run again on the same database.

const ADMIN = 'admin@acme.seed.test';
const suffix = randomBytes(3).toString('hex').toUpperCase();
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

const customers = `external_system,external_id,legal_name,gstin,site_name,site_city,site_pin,contact_name,contact_phone
tally,CUST-${suffix}-1,Sahyadri Packaging ${suffix} Pvt Ltd,,Chakan Plant,Pune,410501,Meera Kulkarni,+919800000001
tally,CUST-${suffix}-1,Sahyadri Packaging ${suffix} Pvt Ltd,,Ranjangaon Unit,Pune,412220,Vikram Patil,+919800000002
tally,CUST-${suffix}-2,Godavari Agro Foods ${suffix},,Main Factory,Nashik,422010,Anil Shinde,+919800000003
`;
const machines = (
  third: string,
) => `external_system,external_id,model,serial_number,owner_customer,site_name,installation_date,distributor,operating_hours
tally,MC-${suffix}-1,PX-${suffix},PX-${suffix}-0041,CUST-${suffix}-1,Chakan Plant,12-03-2024,Acme North Distributors,5120
tally,MC-${suffix}-2,PX-${suffix},PX-${suffix}-0042,CUST-${suffix}-1,Ranjangaon Unit,02-08-2024,,2210
tally,MC-${suffix}-3,PX-${suffix},${third},CUST-${suffix}-2,Main Factory,15-01-2025,,
`;

async function checkFile(page: Page, kind: 'Customers' | 'Machines', text: string) {
  await page.locator('select[name="kind"]').selectOption({ label: kind });
  await page.locator('input[name="importFile"]').setInputFiles({
    name: `${kind.toLowerCase()}.csv`,
    mimeType: 'text/csv',
    buffer: Buffer.from(text),
  });
  await page.getByRole('button', { name: 'Check file' }).click();
  await expect(page.locator('[data-batch]')).toBeVisible({ timeout: 30_000 });
}

test('staff import customers, then machines with an error they fix, and commit each once', async ({
  page,
}) => {
  await signIn(page, ADMIN, seedPassword('SEED_USER_PASSWORD'));
  const makers = (await call(page, 'GET', '/manufacturers')) as {
    id: string;
    is_own_brand: boolean;
  }[];
  await call(page, 'POST', '/models', {
    id: randomUUID(),
    manufacturerId: makers.find((m) => m.is_own_brand)?.id,
    model: `PX-${suffix}`,
  });

  await page.getByRole('link', { name: 'Import' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Import' })).toBeVisible();
  await checkFile(page, 'Customers', customers);
  await expect(page.locator('[data-batch]')).toContainText(
    '3 rows: 2 to add, 0 to update, 0 unchanged, 0 errors',
  );
  await screenshots(page, 'import-customers-checked');
  await page.getByRole('button', { name: 'Commit 2 changes' }).click();
  await expect(page.getByText('Imported: 2 added, 0 updated, 0 unchanged.')).toBeVisible();

  // Machines: the third row has neither a serial nor a reason.
  await checkFile(page, 'Machines', machines(''));
  await expect(page.locator('[data-import-error="required"]')).toContainText(
    'Row 4, serial_number',
  );
  await expect(page.getByRole('button', { name: 'Fix the errors first' })).toBeDisabled();
  await screenshots(page, 'import-machines-errors');
  await checkFile(page, 'Machines', machines(`PX-${suffix}-0043`));
  await expect(page.locator('[data-batch]')).toContainText('3 to add');
  await page.getByRole('button', { name: 'Commit 3 changes' }).click();
  await expect(page.getByText('Imported: 3 added, 0 updated, 0 unchanged.')).toBeVisible();

  // The same file again changes nothing.
  await checkFile(page, 'Machines', machines(`PX-${suffix}-0043`));
  await expect(page.locator('[data-batch]')).toContainText('0 to add, 0 to update, 3 unchanged');

  await page.getByRole('link', { name: 'Machines', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Export CSV' })).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  expect((await download).suggestedFilename()).toBe('machines.csv');
});

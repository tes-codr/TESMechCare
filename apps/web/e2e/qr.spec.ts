import { randomBytes, randomUUID } from 'node:crypto';
import { type Page, expect, test } from '@playwright/test';
import { seedPassword } from './secrets.js';
import { ORIGIN, endSessions, screenshots, signIn } from './support.js';
import { expectAccessible } from './a11y.js';

// M2-9 journey: staff issue and print a label; scanning its link signed in opens the machine,
// signed out shows the public card; a replaced label stops at once; a sheet of labels prints
// from the machine list. The model, customer and machines are made through the API.

const ADMIN = 'admin@acme.seed.test';
const suffix = randomBytes(3).toString('hex').toUpperCase();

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

test('staff print a label; it opens the machine signed in and the card signed out', async ({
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
    model: `QM-${suffix}`,
  });
  const customer = randomUUID();
  const site = randomUUID();
  await call(page, 'POST', '/customers', {
    id: customer,
    legalName: `Tapi Textiles ${suffix} Pvt Ltd`,
    sites: [{ id: site, name: 'Surat Mill' }],
  });
  const machines: string[] = [];
  for (const n of [1, 2, 3]) {
    const id = randomUUID();
    await call(page, 'POST', '/machines', {
      id,
      modelId: model,
      serial: `QR-${suffix}-${n}`,
      customerId: customer,
      siteId: site,
    });
    machines.push(id);
  }

  // Issue and print one label.
  await page.goto(`/machines/${machines[0]}`);
  const issued = page.waitForResponse(
    (r) => r.url().endsWith(`/machines/${machines[0]}/qr`) && r.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Issue and print label' }).click();
  const label = (await (await issued).json()) as { url: string; hint: string };
  await expect(page.getByRole('heading', { level: 1, name: 'Print the label' })).toBeVisible();
  await expect(page.locator(`[data-label="${label.hint}"]`)).toContainText('Scan for service');
  await screenshots(page, 'qr-label');

  // Signed in: the label opens the machine.
  const path = new URL(label.url).pathname;
  await page.goto(path);
  await expect(page).toHaveURL(new RegExp(`/machines/${machines[0]}$`));
  await expect(page.getByText(`Label ending …${label.hint}`)).toBeVisible();

  // Signed out: the public card, with nothing about the customer or machine.
  const visitor = await browser.newContext();
  const scan = await visitor.newPage();
  await scan.goto(path);
  await expect(scan.locator('[data-card]')).toContainText(`QM-${suffix}`);
  await expect(scan.getByText('Sign in to see this machine')).toBeVisible();
  await expect(scan.locator('[data-card]')).not.toContainText('Tapi Textiles');
  await expect(scan.locator('meta[name="robots"]')).toHaveAttribute('content', 'noindex, nofollow');
  await screenshots(scan, 'qr-public-card');

  // Replacing the label stops the old one at once.
  await page.goto(`/machines/${machines[0]}`);
  await page.getByRole('button', { name: 'Replace label' }).click();
  await page.locator('input[name="qrReason"]').fill('Label damaged');
  await page.getByRole('button', { name: 'Replace and print' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Print the label' })).toBeVisible();
  await scan.reload();
  await expect(scan.getByText('This label is not in use.')).toBeVisible();
  await visitor.close();

  // A sheet from the list: the two machines without a label.
  await page.goto('/machines');
  await page.getByRole('button', { name: 'Print labels' }).click();
  const searched = page.waitForResponse(
    (r) => r.url().includes('/api/v1/machines?') && r.url().includes('search='),
  );
  await page.getByLabel('Search').fill(`QR-${suffix}`);
  await searched;
  for (const n of [1, 2, 3]) {
    await page.locator(`[data-machine="QR-${suffix}-${n}"]`).getByLabel('Choose').check();
  }
  await page.getByRole('button', { name: 'Print labels for 3' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Print 2 labels' })).toBeVisible();
  await expect(page.getByText('Already has a label')).toBeVisible();
  await screenshots(page, 'qr-sheet');
});

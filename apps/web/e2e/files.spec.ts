import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { seedPassword } from './secrets.js';
import { endSessions, screenshots, signIn } from './support.js';
import { expectAccessible } from './a11y.js';

// M2-5 journey: the tenant admin uploads a PDF manual to a model and downloads it again. The
// browser sends the file straight to storage through a signed link, as it will on the server.

const ADMIN = 'admin@acme.seed.test';
const suffix = randomBytes(3).toString('hex').toUpperCase();
const MANUAL = Buffer.concat([
  Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n'),
  Buffer.from(`Manual ${suffix}\n`),
  Buffer.from('%%EOF\n'),
]);

// Accessibility (D-087): no serious or critical issue on the page each test ends on.
test.afterEach(async ({ page }) => {
  await expectAccessible(page);
});

test.afterAll(async () => {
  await endSessions([[ADMIN, seedPassword('SEED_USER_PASSWORD')]]);
});

test('the tenant admin uploads a PDF manual to a model and downloads it', async ({ page }) => {
  await signIn(page, ADMIN, seedPassword('SEED_USER_PASSWORD'));
  await page.getByRole('link', { name: 'Catalogue' }).click();
  await page.locator('input[name="model"]').fill(`RX-${suffix}`);
  await page.getByRole('button', { name: 'Add model' }).click();
  await expect(page.getByRole('heading', { level: 1, name: `RX-${suffix}` })).toBeVisible();

  await page.locator('input[name="document"]').setInputFiles({
    name: `RX-${suffix} manual.pdf`,
    mimeType: 'application/pdf',
    buffer: MANUAL,
  });
  await page.locator('input[name="documentTitle"]').fill('Operator manual');
  await page.getByRole('button', { name: 'Add document' }).click();
  const doc = page.locator('[data-document="Operator manual"]');
  await expect(doc).toContainText('Not scanned yet');
  await expect(page.getByRole('button', { name: 'Add document' })).toBeEnabled();
  await screenshots(page, 'files-model-documents');

  const downloading = page.waitForEvent('download');
  await doc.getByRole('button', { name: 'Download' }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe(`RX-${suffix} manual.pdf`);
  expect(readFileSync(await download.path()).equals(MANUAL)).toBe(true);
});

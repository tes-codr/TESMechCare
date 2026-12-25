import type { ChildProcess } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { seedPassword, typeSecret } from './secrets.js';
import {
  addPerson,
  endSessions,
  linkFromMailpit,
  screenshots,
  signIn,
  startWorker,
} from './support.js';
import { expectAccessible } from './a11y.js';

// M1-11 journey: the seeded tenant admin adds a distributor admin on the Add person screen;
// that person joins through the emailed invitation and adds a distributor engineer, who gets
// an invitation too. Then the tenant admin opens the person, the distributors, teams and org
// units. Desktop and phone screenshots of every new screen.

const ADMIN = 'admin@acme.seed.test';
const DISTRIBUTOR = 'Acme North Distributors';
const suffix = randomBytes(3).toString('hex');
const distAdmin = `dist-admin-${randomUUID()}@example.test`;
const distAdminName = `Neha Distributor ${suffix}`;
const distAdminPassword = `dist ${randomBytes(6).toString('hex')} words`;
const engineer = `dist-engineer-${randomUUID()}@example.test`;
const engineerName = `Arjun Engineer ${suffix}`;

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
    [distAdmin, distAdminPassword],
    [ADMIN, seedPassword('SEED_USER_PASSWORD')],
  ]);
});

test('a tenant admin invites a distributor admin, who invites a distributor engineer', async ({
  page,
}) => {
  await signIn(page, ADMIN, seedPassword('SEED_USER_PASSWORD'));
  await page.getByRole('link', { name: 'People' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
  await screenshots(page, 'people-list');

  await page.goto('/people/new');
  await page.locator('select[name="role"]').selectOption({ label: 'Distributor administrator' });
  await expect(page.locator('select[name="distributorId"]')).toBeVisible();
  await screenshots(page, 'people-add');
  await addPerson(page, {
    name: distAdminName,
    email: distAdmin,
    role: 'Distributor administrator',
    distributor: DISTRIBUTOR,
  });
  await expect(page.getByText('Invitation sent', { exact: true })).toBeVisible();
  // An invited person cannot be suspended: the page offers cancel and send again instead.
  await expect(page.getByRole('button', { name: 'Suspend' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send invitation again' })).toBeVisible();
  await screenshots(page, 'people-person-invited');
  await page.getByRole('button', { name: 'Sign out' }).click();

  // The distributor admin joins.
  await page.goto(await linkFromMailpit(distAdmin, '/accept-invitation'));
  await page.getByLabel('Your name').fill(distAdminName);
  await typeSecret(page.locator('input[name="newPassword"]'), distAdminPassword);
  await typeSecret(page.locator('input[name="repeatPassword"]'), distAdminPassword);
  await page.getByRole('button', { name: 'Create my account' }).click();
  await expect(page.getByRole('status')).toContainText('Your account is ready');
  await signIn(page, distAdmin, distAdminPassword);
  await expect(
    page.getByRole('heading', { level: 1, name: `Welcome, ${distAdminName}` }),
  ).toBeVisible();

  // …and adds a distributor engineer: only distributor roles, no distributor choice.
  // Search, so the person is found whatever page they would fall on (20 people per page).
  await page.getByRole('link', { name: 'People' }).click();
  await page.getByLabel('Search').fill(distAdminName);
  await expect(page.locator(`[data-person="${distAdmin}"]`)).toBeVisible();
  await page.goto('/people/new');
  await expect(page.getByRole('heading', { level: 1, name: 'Add person' })).toBeVisible();
  const roles = await page.locator('select[name="role"] option').allTextContents();
  expect(roles).toEqual(['Distributor administrator', 'Distributor engineer']);
  await expect(page.locator('select[name="distributorId"]')).toHaveCount(0);
  await addPerson(page, {
    name: engineerName,
    email: engineer,
    role: 'Distributor engineer',
    phone: '+91 98111 22233',
  });
  expect(await linkFromMailpit(engineer, '/accept-invitation')).toContain('#token=');
  await page.getByRole('link', { name: 'People' }).click();
  await page.getByLabel('Search').fill(engineerName);
  await expect(page.locator(`[data-person="${engineer}"]`)).toContainText('Invitation sent');
  await screenshots(page, 'people-list-distributor-admin');
  await page.getByRole('button', { name: 'Sign out' }).click();

  // The tenant admin sees the distributor admin as active, with a contact email.
  await signIn(page, ADMIN, seedPassword('SEED_USER_PASSWORD'));
  await page.goto('/people');
  await page.getByLabel('Search').fill(distAdminName);
  await page.locator(`[data-person="${distAdmin}"]`).getByRole('button', { name: 'Open' }).click();
  await expect(page.getByRole('heading', { level: 1, name: distAdminName })).toBeVisible();
  await expect(page.getByLabel('Contact email')).toHaveValue(distAdmin);
  await expect(page.getByText('It does not change the email they sign in with')).toBeVisible();
  await screenshots(page, 'people-person-active');

  await page.getByRole('link', { name: 'Distributors' }).click();
  await expect(page.locator(`[data-distributor="${DISTRIBUTOR}"]`)).toBeVisible();
  await screenshots(page, 'people-distributors');
  await page.getByRole('link', { name: 'Teams' }).click();
  await page.locator('input[name="teamName"]').fill(`Pune service ${suffix}`);
  await page.getByRole('button', { name: 'Add team' }).click();
  await expect(page.locator(`[data-team="Pune service ${suffix}"]`)).toBeVisible();
  await screenshots(page, 'people-teams');
  await page.getByRole('link', { name: 'Org units' }).click();
  await page.locator('input[name="unitName"]').fill(`Pune branch ${suffix}`);
  await page.getByRole('button', { name: 'Add org unit' }).click();
  await expect(page.locator(`[data-org-unit="Pune branch ${suffix}"]`)).toBeVisible();
  await screenshots(page, 'people-org-units');
});

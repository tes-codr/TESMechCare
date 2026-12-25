import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import {
  type AuthApp,
  Browser,
  inTenant,
  latestEmailToken,
  makeTesAdmin,
  newPassword,
  newUser,
  startAuthApp,
} from '../../common/auth/testing/auth-harness.js';
import { type DbClient, createDbClient } from '../../common/db/prisma.js';
import { testDatabaseUrl, testPools } from '../../common/db/testing/test-databases.js';
import { ImportPlanner } from './import-planner.js';
import { runDryRun } from './imports.service.js';
import { pilotSample } from './pilot-sample.js';

// M2-12 pilot data trial, the part that can be done now: the made-up sample of 300 customers,
// 500 sites and 2,000 machines is imported with a dry run and a commit through the API, then
// the Machines list, a search by serial and a machine passport are timed (each 20 times; median
// and 95th percentile). Results go to test-results/pilot-trial.json for
// docs/design/m2-pilot-trial.md, and the sample files to test-results/pilot-sample/.

const pools = testPools();
let api: AuthApp;
let app: DbClient;
const OUT = resolve(import.meta.dirname, '../../../test-results');

beforeAll(async () => {
  api = await startAuthApp();
  app = createDbClient({ connectionString: testDatabaseUrl('app'), maxConnections: 4 });
});

afterAll(async () => {
  await api.close();
  await app.$disconnect();
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

const ms = (start: bigint) => Number(process.hrtime.bigint() - start) / 1e6;

async function timed<T>(fn: () => Promise<T>): Promise<{ result: T; ms: number }> {
  const start = process.hrtime.bigint();
  const result = await fn();
  return { result, ms: ms(start) };
}

async function repeat(fn: () => Promise<unknown>, times = 20) {
  const all: number[] = [];
  for (let i = 0; i < times; i += 1) all.push((await timed(fn)).ms);
  all.sort((a, b) => a - b);
  return {
    medianMs: Math.round(all[Math.floor(all.length / 2)] ?? 0),
    p95Ms: Math.round(all[Math.ceil(all.length * 0.95) - 1] ?? 0),
  };
}

it('M2-12: imports the 2,000-machine sample and times the machine screens', async () => {
  const tes = await newUser(pools);
  await makeTesAdmin(pools, tes.id);
  const platform = new Browser(api.base);
  await platform.signIn(tes.email, tes.password);
  const tenant = randomUUID();
  const adminEmail = `trial-${randomUUID()}@example.test`;
  await platform.call('POST', '/platform/tenants', {
    id: tenant,
    name: `Pilot trial ${tenant.slice(0, 8)}`,
    modules: ['REGISTRY', 'CUSTOMER'],
    firstAdmin: { name: 'Admin', email: adminEmail },
  });
  const token = await latestEmailToken(pools, api.keyring, adminEmail, 'invitation');
  const password = newPassword();
  const admin = new Browser(api.base);
  await admin.call('POST', '/auth/invitations/accept', { token, name: 'Admin', password });
  await admin.signIn(adminEmail, password);
  const distributor = 'Trial North Distributors';
  await inTenant(pools, tenant, 'INSERT INTO app.distributors (tenant_id, name) VALUES ($1, $2)', [
    tenant,
    distributor,
  ]);
  const sample = pilotSample(distributor);
  mkdirSync(resolve(OUT, 'pilot-sample'), { recursive: true });
  writeFileSync(resolve(OUT, 'pilot-sample/customers.csv'), sample.customers);
  writeFileSync(resolve(OUT, 'pilot-sample/machines.csv'), sample.machines);
  const makers = (await admin.call('GET', '/manufacturers')).body as unknown as {
    id: string;
    is_own_brand: boolean;
  }[];
  for (const model of sample.models) {
    await admin.call('POST', '/models', {
      id: randomUUID(),
      manufacturerId: makers.find((m) => m.is_own_brand)?.id,
      model,
    });
  }
  const planner = api.app.get(ImportPlanner);

  async function importFile(kind: 'customers' | 'machines', text: string) {
    const bytes = Buffer.from(text);
    const fileId = randomUUID();
    const upload = await timed(async () => {
      const created = await admin.call('POST', '/files', {
        id: fileId,
        filename: `${kind}.csv`,
        contentType: 'text/csv',
        size: bytes.length,
      });
      await fetch((created.body['upload'] as { url: string }).url, {
        method: 'PUT',
        headers: { 'content-type': 'text/csv' },
        body: bytes,
      });
      await admin.call('POST', `/files/${fileId}/complete`);
    });
    const id = randomUUID();
    await admin.call('POST', `/imports/${kind}`, { id, fileId });
    const dry = await timed(() => runDryRun(app, api.storage, planner, tenant, id));
    const batch = (await admin.call('GET', `/imports/${id}`)).body;
    expect(batch['errorCount']).toBe(0);
    const commit = await timed(() =>
      admin.call('POST', `/imports/${id}/commit`, { version: batch['version'] }),
    );
    expect(
      commit.result.status,
      `${kind}: ${JSON.stringify(commit.result.body)} ${api.logs.lines.slice(-5).join(' | ')}`,
    ).toBe(200);
    return {
      bytes: bytes.length,
      rows: batch['rowCount'],
      counts: commit.result.body['counts'],
      uploadMs: Math.round(upload.ms),
      dryRunMs: Math.round(dry.ms),
      commitMs: Math.round(commit.ms),
    };
  }

  const customers = await importFile('customers', sample.customers);
  const machines = await importFile('machines', sample.machines);
  const found = await admin.call('GET', `/machines?search=${sample.someSerial}`);
  const machineId = (found.body['items'] as { id: string }[])[0]?.id ?? '';
  expect(machineId).not.toBe('');
  const passport = () =>
    Promise.all([
      admin.call('GET', `/machines/${machineId}`),
      admin.call('GET', `/machines/${machineId}/ownership`),
      admin.call('GET', `/machines/${machineId}/readings?pageSize=10`),
      admin.call('GET', `/machines/${machineId}/timeline?pageSize=10`),
      admin.call('GET', `/machines/${machineId}/attachments`),
      admin.call('GET', `/machines/${machineId}/qr`),
    ]);
  const results = {
    ranAt: new Date().toISOString(),
    machine: { node: process.version, platform: process.platform },
    customers,
    machines,
    machinesList: await repeat(() => admin.call('GET', '/machines?pageSize=20')),
    machinesListLastPage: await repeat(() => admin.call('GET', '/machines?pageSize=20&page=100')),
    searchBySerial: await repeat(() => admin.call('GET', `/machines?search=${sample.someSerial}`)),
    searchByCustomer: await repeat(() =>
      admin.call('GET', '/machines?search=Trial%20Pharma%20006'),
    ),
    passport: await repeat(passport),
  };
  mkdirSync(OUT, { recursive: true });
  writeFileSync(resolve(OUT, 'pilot-trial.json'), `${JSON.stringify(results, null, 2)}\n`);
  console.log(JSON.stringify(results, null, 2));
});

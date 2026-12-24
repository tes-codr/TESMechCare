import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

// M2-10 (FR-CUS-004 V1 part, FR-CUS-005 V1 part, FR-ANA-002 export part; plan section 4; the
// owner's rules 1-6): CSV import with a dry run and one commit, and export, through the HTTP API.
// Tests have no worker: they run the worker's dry run function with the API's own planner.

const pools = testPools();
let api: AuthApp;
let tesBrowser: Browser;
let app: DbClient;
const browser = () => new Browser(api.base);
const email = () => `imp-${randomUUID()}@example.test`;

beforeAll(async () => {
  api = await startAuthApp();
  app = createDbClient({ connectionString: testDatabaseUrl('app'), maxConnections: 4 });
  const tes = await newUser(pools);
  await makeTesAdmin(pools, tes.id);
  tesBrowser = browser();
  expect((await tesBrowser.signIn(tes.email, tes.password)).status).toBe(200);
}, 60_000);

afterAll(async () => {
  await api.close();
  await app.$disconnect();
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

async function join(address: string): Promise<Browser> {
  const token = await latestEmailToken(pools, api.keyring, address, 'invitation');
  const password = newPassword();
  const b = browser();
  const accepted = await b.call('POST', '/auth/invitations/accept', {
    token,
    name: 'Joined',
    password,
  });
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  expect((await b.signIn(address, password)).status).toBe(200);
  return b;
}

interface Org {
  tenant: string;
  admin: Browser;
  distributor: string;
}

const DISTRIBUTOR = 'Acme North Distributors';

async function org(): Promise<Org> {
  const tenant = randomUUID();
  const adminEmail = email();
  const created = await tesBrowser.call('POST', '/platform/tenants', {
    id: tenant,
    name: `Imports ${tenant.slice(0, 8)}`,
    modules: ['REGISTRY', 'CUSTOMER'],
    firstAdmin: { name: 'Admin', email: adminEmail },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const admin = await join(adminEmail);
  const makers = (await admin.call('GET', '/manufacturers')).body as unknown as {
    id: string;
    is_own_brand: boolean;
  }[];
  const own = makers.find((m) => m.is_own_brand)?.id;
  for (const model of ['PX-200', 'RX-50']) {
    expect(
      (await admin.call('POST', '/models', { id: randomUUID(), manufacturerId: own, model }))
        .status,
    ).toBe(201);
  }
  const distributor = randomUUID();
  await inTenant(
    pools,
    tenant,
    'INSERT INTO app.distributors (id, tenant_id, name) VALUES ($1, $2, $3)',
    [distributor, tenant, DISTRIBUTOR],
  );
  return { tenant, admin, distributor };
}

async function upload(b: Browser, text: string | Buffer): Promise<string> {
  const bytes = typeof text === 'string' ? Buffer.from(text, 'utf8') : text;
  const id = randomUUID();
  const created = await b.call('POST', '/files', {
    id,
    filename: 'import.csv',
    contentType: 'text/csv',
    size: bytes.length,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  await fetch((created.body['upload'] as { url: string }).url, {
    method: 'PUT',
    headers: { 'content-type': 'text/csv' },
    body: bytes,
  });
  const done = await b.call('POST', `/files/${id}/complete`);
  expect(done.status, JSON.stringify(done.body)).toBe(200);
  return id;
}

interface Batch {
  id: string;
  status: string;
  rowCount: number;
  errorCount: number;
  counts: { create: number; update: number; unchanged: number };
  warnings: string[];
  failedReason: string | null;
  version: number;
  errors: { row: number; field: string | null; code: string; message: string }[];
}

/** Upload, start and run the dry run as the worker would; the batch as the screen sees it. */
async function dryRun(o: Org, b: Browser, kind: 'customers' | 'machines', text: string | Buffer) {
  const fileId = await upload(b, text);
  const id = randomUUID();
  const started = await b.call('POST', `/imports/${kind}`, { id, fileId });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  await runDryRun(app, api.storage, api.app.get(ImportPlanner), o.tenant, id);
  return (await b.call('GET', `/imports/${id}`)).body as unknown as Batch;
}

const commit = (b: Browser, batch: Batch) =>
  b.call('POST', `/imports/${batch.id}/commit`, { version: batch.version });

async function count(o: Org, table: string): Promise<number> {
  const rows = await inTenant<{ n: number }>(
    pools,
    o.tenant,
    `SELECT count(*)::int AS n FROM app.${table}`,
  );
  return rows[0]?.n ?? 0;
}

// The plan's sample files (section 4).
const CUSTOMERS = `external_system,external_id,legal_name,gstin,site_name,site_city,site_pin,contact_name,contact_phone
tally,CUST-0001,Sahyadri Packaging Pvt Ltd,27AAACS1234F1Z5,Chakan Plant,Pune,410501,Meera Kulkarni,+919800000001
tally,CUST-0001,Sahyadri Packaging Pvt Ltd,27AAACS1234F1Z5,Ranjangaon Unit,Pune,412220,Vikram Patil,+919800000002
tally,CUST-0002,Godavari Agro Foods,,Main Factory,Nashik,422010,Anil Shinde,+919800000003
`;
const MACHINES = `external_system,external_id,model,serial_number,owner_customer,site_name,installation_date,distributor,operating_hours
tally,MC-1001,PX-200,PX200-23-0041,CUST-0001,Chakan Plant,12-03-2024,${DISTRIBUTOR},5120
tally,MC-1002,PX-200,px200 23 0042,CUST-0001,Ranjangaon Unit,02-08-2024,,2210
tally,MC-1003,RX-50,,CUST-0002,Main Factory,15-01-2025,,
`;
const MACHINES_FIXED = MACHINES.replace(
  'tally,MC-1003,RX-50,,',
  'tally,MC-1003,RX-50,RX50-25-0007,',
);

describe('M2-10 file rules (rule 1)', () => {
  it('FR-CUS-004: UTF-8 with or without a byte-order mark is read; anything else is refused clearly', async () => {
    const o = await org();
    const withBom = await dryRun(
      o,
      o.admin,
      'customers',
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(CUSTOMERS)]),
    );
    expect(withBom).toMatchObject({ status: 'dry_run_ready', errorCount: 0 });
    // Windows-1252 (é as one byte) and UTF-16 are refused when they are uploaded.
    for (const bytes of [
      Buffer.from('legal_name,site_name\nCaf\xe9 Ltd,Main\n', 'latin1'),
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('legal_name,site_name\n', 'utf16le')]),
    ]) {
      const id = randomUUID();
      const created = await o.admin.call('POST', '/files', {
        id,
        filename: 'x.csv',
        contentType: 'text/csv',
        size: bytes.length,
      });
      await fetch((created.body['upload'] as { url: string }).url, {
        method: 'PUT',
        headers: { 'content-type': 'text/csv' },
        body: bytes,
      });
      const done = await o.admin.call('POST', `/files/${id}/complete`);
      expect(done.status).toBe(400);
      expect(done.body['message']).toContain('This file is not UTF-8 text');
    }
  });

  it('FR-CUS-004: more than 5,000 rows fails the batch with a clear reason', async () => {
    const o = await org();
    const rows = Array.from({ length: 5_001 }, (_, i) => `Customer ${i},Site`).join('\n');
    const batch = await dryRun(o, o.admin, 'customers', `legal_name,site_name\n${rows}\n`);
    expect(batch.status).toBe('failed');
    expect(batch.failedReason).toContain('at most 5000');
  });
});

describe('M2-10 dry run and commit (rules 2, 3)', () => {
  it('FR-CUS-004: the dry run writes only the batch and its errors; commit once; a second commit is 409', async () => {
    const o = await org();
    const before = await count(o, 'customers');
    const batch = await dryRun(o, o.admin, 'customers', CUSTOMERS);
    expect(batch).toMatchObject({
      status: 'dry_run_ready',
      rowCount: 3,
      errorCount: 0,
      counts: { create: 2, update: 0, unchanged: 0 },
    });
    expect(await count(o, 'customers')).toBe(before);
    const results = await Promise.all([commit(o.admin, batch), commit(o.admin, batch)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await count(o, 'customers')).toBe(before + 2);
    expect(await count(o, 'customer_sites')).toBe(3);
    expect(await count(o, 'contacts')).toBe(3);
    expect((await commit(o.admin, batch)).status).toBe(409);
  });

  it('FR-CUS-004: importing the same files again creates nothing and reports every record unchanged', async () => {
    const o = await org();
    expect((await commit(o.admin, await dryRun(o, o.admin, 'customers', CUSTOMERS))).status).toBe(
      200,
    );
    expect(
      (await commit(o.admin, await dryRun(o, o.admin, 'machines', MACHINES_FIXED))).status,
    ).toBe(200);
    const totals = async () => [
      await count(o, 'customers'),
      await count(o, 'customer_sites'),
      await count(o, 'contacts'),
      await count(o, 'machines'),
      await count(o, 'machine_readings'),
    ];
    const before = await totals();
    const customers = await dryRun(o, o.admin, 'customers', CUSTOMERS);
    expect(customers.counts).toEqual({ create: 0, update: 0, unchanged: 2 });
    const machines = await dryRun(o, o.admin, 'machines', MACHINES_FIXED);
    expect(machines.counts).toEqual({ create: 0, update: 0, unchanged: 3 });
    expect((await commit(o.admin, customers)).status).toBe(200);
    expect((await commit(o.admin, machines)).status).toBe(200);
    expect(await totals()).toEqual(before);
    // The imported machines: approved, serial normalised, distributor link, hours reading.
    const rows = await inTenant<{
      serial_norm: string;
      approval_status: string;
      linked: boolean;
      hours: string | null;
    }>(
      pools,
      o.tenant,
      `SELECT m.serial_norm, m.approval_status,
              EXISTS (SELECT 1 FROM app.machine_distributor_links l WHERE l.machine_id = m.id AND l.valid_to IS NULL) AS linked,
              (SELECT r.value::text FROM app.machine_readings r WHERE r.machine_id = m.id AND r.source_type = 'import') AS hours
       FROM app.machines m ORDER BY m.serial_norm`,
    );
    expect(rows).toEqual([
      {
        serial_norm: 'PX200-23-0041',
        approval_status: 'approved',
        linked: true,
        hours: '5120.000',
      },
      { serial_norm: 'PX200230042', approval_status: 'approved', linked: false, hours: '2210.000' },
      { serial_norm: 'RX50-25-0007', approval_status: 'approved', linked: false, hours: null },
    ]);
  });

  it('FR-CUS-004: a row with an error blocks the commit; the error report lists it with its values', async () => {
    const o = await org();
    expect((await commit(o.admin, await dryRun(o, o.admin, 'customers', CUSTOMERS))).status).toBe(
      200,
    );
    const batch = await dryRun(o, o.admin, 'machines', MACHINES);
    expect(batch.errors).toEqual([
      {
        row: 4,
        field: 'serial_number',
        code: 'required',
        message: 'Give the serial number, or the reason there is none',
      },
    ]);
    expect((await commit(o.admin, batch)).status).toBe(409);
    const report = await fetch(`${api.base}/imports/${batch.id}/errors.csv`, {
      headers: {
        cookie: [...o.admin.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
        'x-forwarded-for': o.admin.ip,
      },
    });
    const text = await report.text();
    expect(text.split('\r\n')[0]).toBe(
      'row,column,error,message,external_system,external_id,model,serial_number,owner_customer,site_name,installation_date,distributor,operating_hours',
    );
    expect(text).toContain('4,serial_number,required,');
    expect(text).toContain('MC-1003');
  });

  it('FR-CUS-004: records that change after the dry run fail the commit, which writes nothing', async () => {
    const o = await org();
    expect((await commit(o.admin, await dryRun(o, o.admin, 'customers', CUSTOMERS))).status).toBe(
      200,
    );
    const batch = await dryRun(o, o.admin, 'machines', MACHINES_FIXED);
    expect(batch.errorCount).toBe(0);
    // Meanwhile someone registers PX200-23-0041 for another customer.
    const godavari = await inTenant<{ id: string; site: string }>(
      pools,
      o.tenant,
      `SELECT c.id::text AS id, s.id::text AS site FROM app.customers c
       JOIN app.customer_sites s ON s.customer_id = c.id WHERE c.legal_name = 'Godavari Agro Foods'`,
    );
    const model = await inTenant<{ id: string }>(
      pools,
      o.tenant,
      `SELECT id::text AS id FROM app.product_models WHERE model = 'PX-200'`,
    );
    const registered = await o.admin.call('POST', '/machines', {
      id: randomUUID(),
      modelId: model[0]?.id,
      serial: 'PX200-23-0041',
      customerId: godavari[0]?.id,
      siteId: godavari[0]?.site,
    });
    expect(registered.status, JSON.stringify(registered.body)).toBe(201);
    const machinesBefore = await count(o, 'machines');
    const late = await commit(o.admin, batch);
    expect(late.status).toBe(409);
    expect(await count(o, 'machines')).toBe(machinesBefore);
    const failed = (await o.admin.call('GET', `/imports/${batch.id}`)).body as unknown as Batch;
    expect(failed.status).toBe('failed');
    expect(failed.errors.map((e) => e.code)).toContain('changed_in_machinecare');
  });

  it('Q-M2-4: more than one matching customer is an error for review, never a guess', async () => {
    const o = await org();
    for (const site of ['North', 'South']) {
      await o.admin.call('POST', '/customers', {
        id: randomUUID(),
        legalName: 'Twin Traders',
        sites: [{ id: randomUUID(), name: site }],
      });
    }
    const batch = await dryRun(
      o,
      o.admin,
      'machines',
      'model,serial_number,owner_customer,site_name\nPX-200,TW-1,Twin Traders,North\n',
    );
    expect(batch.errors.map((e) => e.code)).toEqual(['ambiguous_customer']);
  });
});

describe('M2-10 error codes (rule 6)', () => {
  it('FR-CUS-004: every row error code appears for its kind of mistake', async () => {
    const o = await org();
    expect((await commit(o.admin, await dryRun(o, o.admin, 'customers', CUSTOMERS))).status).toBe(
      200,
    );
    expect(
      (await commit(o.admin, await dryRun(o, o.admin, 'machines', MACHINES_FIXED))).status,
    ).toBe(200);
    await o.admin.call('POST', '/customers', {
      id: randomUUID(),
      legalName: 'Twin Traders',
      sites: [{ id: randomUUID(), name: 'A' }],
    });
    await o.admin.call('POST', '/customers', {
      id: randomUUID(),
      legalName: 'Twin Traders',
      sites: [{ id: randomUUID(), name: 'B' }],
    });
    const codes = async (kind: 'customers' | 'machines', text: string) =>
      (await dryRun(o, o.admin, kind, text)).errors.map((e) => e.code).sort();
    expect(await codes('customers', 'legal_name,site_name,colour\nA,B,red\n')).toEqual([
      'unknown_column',
    ]);
    expect(await codes('customers', 'legal_name\nA\n')).toEqual(['missing_column']);
    expect(
      await codes(
        'customers',
        `legal_name,gstin,site_name,contact_name,contact_email,contact_phone,external_system,display_name
Short Row,Main
,,Site,,,,,
Bad Gstin,123,Site,,,,,
Bad Mail,,Site,Raj,not-mail,,,
Bad Phone,,Site,Raj,,12,,
Same Co,,Site,,,,,One
Same Co,,Other,,,,,Two
Bad System,,Site,,,,Tally Sys,
`,
      ),
    ).toEqual(
      [
        'conflicting_values',
        'invalid_email',
        'invalid_format',
        'invalid_gstin',
        'invalid_phone',
        'required',
        'required',
        'wrong_columns',
      ].sort(),
    );
    expect(
      await codes(
        'machines',
        `external_system,external_id,manufacturer,model,serial_number,owner_customer,site_name,installation_date,distributor,operating_hours
,,,PX-200,D1,CUST-0001,Chakan Plant,31-02-2024,,
,,,PX-200,D2,CUST-0001,Chakan Plant,,,many
,,,PX-200,D3,CUST-0001,Chakan Plant,,,
,,,PX-200,D3,CUST-0001,Chakan Plant,,,
,,,PX-200,D4,Twin Traders,A,,,
,,,PX-200,D5,Nobody Ltd,Chakan Plant,,,
,,,PX-200,D6,CUST-0001,Nowhere,,,
,,Zeta Motors,PX-200,D7,CUST-0001,Chakan Plant,,,
,,,ZX-1,D8,CUST-0001,Chakan Plant,,,
,,,PX-200,D9,CUST-0001,Chakan Plant,,Unknown Dist,
tally,MC-1002,,PX-200,PX200-23-0041,CUST-0001,Chakan Plant,,,
tally,MC-1003,,PX-200,RX50-25-0007,CUST-0002,Main Factory,,,
`,
      ),
    ).toEqual(
      [
        'invalid_date',
        'invalid_number',
        'duplicate_in_file',
        'ambiguous_customer',
        'unknown_customer',
        'unknown_site',
        'unknown_manufacturer',
        'unknown_model',
        'unknown_distributor',
        'serial_taken_by_other_machine',
        'changed_in_machinecare',
      ].sort(),
    );
  });
});

describe('M2-10 scope (rule 4) and export (rule 5)', () => {
  async function distributorAdmin(o: Org): Promise<Browser> {
    const address = email();
    const added = await o.admin.call('POST', '/memberships', {
      id: randomUUID(),
      name: 'Dist Admin',
      email: address,
      roles: ['distributor_admin'],
      distributorId: o.distributor,
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    return join(address);
  }

  it('FR-CUS-004: a distributor user imports only into their own scope; others are errors', async () => {
    const o = await org();
    expect((await commit(o.admin, await dryRun(o, o.admin, 'customers', CUSTOMERS))).status).toBe(
      200,
    );
    const dist = await distributorAdmin(o);
    // Their own customer is created as theirs; the manufacturer's customer is outside.
    const own = await dryRun(
      o,
      dist,
      'customers',
      'legal_name,site_name\nKaveri Dist Customer,Hosur\nGodavari Agro Foods,Main Factory\n',
    );
    expect(own.errors.map((e) => [e.row, e.code])).toEqual([[3, 'out_of_scope']]);
    const ownOnly = await dryRun(
      o,
      dist,
      'customers',
      'legal_name,site_name\nKaveri Dist Customer,Hosur\n',
    );
    expect((await commit(dist, ownOnly)).status).toBe(200);
    const machines = await dryRun(
      o,
      dist,
      'machines',
      'model,serial_number,owner_customer,site_name\nPX-200,KD-1,Kaveri Dist Customer,Hosur\nPX-200,KD-2,CUST-0002,Main Factory\n',
    );
    expect(machines.errors.map((e) => [e.row, e.code])).toEqual([[3, 'out_of_scope']]);
    const mine = await dryRun(
      o,
      dist,
      'machines',
      'model,serial_number,owner_customer,site_name\nPX-200,KD-1,Kaveri Dist Customer,Hosur\n',
    );
    expect((await commit(dist, mine)).status).toBe(200);
    const rows = await inTenant<{ approval_status: string; distributor: string }>(
      pools,
      o.tenant,
      `SELECT m.approval_status, l.distributor_id::text AS distributor FROM app.machines m
       JOIN app.machine_distributor_links l ON l.machine_id = m.id AND l.valid_to IS NULL WHERE m.serial_norm = 'KD-1'`,
    );
    expect(rows).toEqual([{ approval_status: 'pending', distributor: o.distributor }]);
    // The manufacturer's batch is not theirs to see.
    const staffBatch = await dryRun(o, o.admin, 'customers', CUSTOMERS);
    expect((await dist.call('GET', `/imports/${staffBatch.id}`)).status).toBe(404);
  });

  it('FR-ANA-002: export holds only rows in scope, and a formula-like cell gets an apostrophe', async () => {
    const o = await org();
    expect((await commit(o.admin, await dryRun(o, o.admin, 'customers', CUSTOMERS))).status).toBe(
      200,
    );
    for (const name of ['=HYPERLINK("http://x","y")', '+SUM(1)', '-1+2', '@cmd', '\tTabbed']) {
      await o.admin.call('POST', '/customers', {
        id: randomUUID(),
        legalName: name.trim() === name ? name : 'Tabbed',
        sites: [{ id: randomUUID(), name: `${name} site` }],
      });
    }
    const cookie = (b: Browser) => ({
      cookie: [...b.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
      'x-forwarded-for': b.ip,
    });
    // fetch().text() drops a byte-order mark, so the bytes are read.
    const bytes = Buffer.from(
      await (
        await fetch(`${api.base}/exports/customers.csv`, { headers: cookie(o.admin) })
      ).arrayBuffer(),
    );
    expect([...bytes.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
    const file = bytes.toString('utf8');
    expect(file).toContain(`"'=HYPERLINK(""http://x"",""y"")"`);
    expect(file).toContain("'+SUM(1)");
    expect(file).toContain("'-1+2");
    expect(file).toContain("'@cmd");
    expect(file).not.toMatch(/(^|,)=HYPERLINK/m);
    const dist = await distributorAdmin(o);
    await dist.call('POST', '/customers', {
      id: randomUUID(),
      legalName: 'Dist Own Co',
      sites: [{ id: randomUUID(), name: 'Yard' }],
    });
    const theirs = await (
      await fetch(`${api.base}/exports/customers.csv`, { headers: cookie(dist) })
    ).text();
    expect(theirs).toContain('Dist Own Co');
    expect(theirs).not.toContain('Sahyadri');
    // The machines export round-trips: the same file imports as unchanged.
    expect(
      (await commit(o.admin, await dryRun(o, o.admin, 'machines', MACHINES_FIXED))).status,
    ).toBe(200);
    const machines = await (
      await fetch(`${api.base}/exports/machines.csv`, { headers: cookie(o.admin) })
    ).text();
    const again = await dryRun(o, o.admin, 'machines', machines);
    expect(again.errors).toEqual([]);
    expect(again.counts).toEqual({ create: 0, update: 0, unchanged: 3 });
  });
});

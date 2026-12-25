import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AuthApp,
  Browser,
  addMember,
  inTenant,
  latestEmailToken,
  makeTesAdmin,
  newPassword,
  newUser,
  startAuthApp,
} from '../../common/auth/testing/auth-harness.js';
import { testPools } from '../../common/db/testing/test-databases.js';

// M2-6 (FR-MCH-001, FR-MCH-002, FR-MCH-004 V1 part, FR-INS-006 approval part, AC-001, AC-016,
// D-077, D-078): machines through the HTTP API on the test database. Tenants are made through
// the TES admin's create-tenant endpoint with Machine Registry and Customer Management on.

const pools = testPools();
let api: AuthApp;
let tesBrowser: Browser;
const browser = () => new Browser(api.base);
const email = () => `mch-${randomUUID()}@example.test`;

beforeAll(async () => {
  api = await startAuthApp();
  const tes = await newUser(pools);
  await makeTesAdmin(pools, tes.id);
  tesBrowser = browser();
  expect((await tesBrowser.signIn(tes.email, tes.password)).status).toBe(200);
}, 60_000);

afterAll(async () => {
  await api.close();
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
  /** The own-brand manufacturer's model, with one catalogue component. */
  model: string;
  component: string;
  manufacturer: string;
  /** A customer with two sites. */
  customer: { id: string; sites: [string, string] };
}

async function newCustomer(admin: Browser, name = 'Sahyadri Packaging') {
  const id = randomUUID();
  const sites: [string, string] = [randomUUID(), randomUUID()];
  const created = await admin.call('POST', '/customers', {
    id,
    legalName: `${name} Pvt Ltd`,
    displayName: name,
    sites: [
      { id: sites[0], name: 'Chakan Plant' },
      { id: sites[1], name: 'Ranjangaon Unit' },
    ],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return { id, sites };
}

async function newModel(admin: Browser, manufacturer: string, name = 'RX-200') {
  const model = randomUUID();
  const component = randomUUID();
  expect(
    (
      await admin.call('POST', '/models', {
        id: model,
        manufacturerId: manufacturer,
        model: `${name}-${model.slice(0, 4)}`,
      })
    ).status,
  ).toBe(201);
  expect(
    (await admin.call('POST', `/models/${model}/components`, { id: component, name: 'Spindle' }))
      .status,
  ).toBe(201);
  return { model, component };
}

async function org(): Promise<Org> {
  const tenant = randomUUID();
  const adminEmail = email();
  const created = await tesBrowser.call('POST', '/platform/tenants', {
    id: tenant,
    name: `Machines ${tenant.slice(0, 8)}`,
    modules: ['REGISTRY', 'CUSTOMER'],
    firstAdmin: { name: 'Admin', email: adminEmail },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const admin = await join(adminEmail);
  const manufacturers = await admin.call('GET', '/manufacturers');
  const manufacturer = (
    manufacturers.body as unknown as { id: string; is_own_brand: boolean }[]
  ).filter((m) => m.is_own_brand)[0]?.id;
  if (!manufacturer) throw new Error('no own brand');
  const { model, component } = await newModel(admin, manufacturer);
  return { tenant, admin, model, component, manufacturer, customer: await newCustomer(admin) };
}

/** A staff member with these roles, signed in. */
async function staff(o: Org, roles: string[]): Promise<Browser> {
  const user = await newUser(pools);
  await addMember(pools, o.tenant, user, roles);
  const b = browser();
  expect((await b.signIn(user.email, user.password)).status).toBe(200);
  return b;
}

/** A distributor in the tenant and one of its people with this role, signed in. */
async function distributorUser(
  o: Org,
  role = 'distributor_admin',
  distributor = randomUUID(),
): Promise<{ distributor: string; browser: Browser }> {
  await inTenant(
    pools,
    o.tenant,
    `INSERT INTO app.distributors (id, tenant_id, name) VALUES ($1, $2, 'Dist')
     ON CONFLICT (id) DO NOTHING`,
    [distributor, o.tenant],
  );
  const address = email();
  const added = await o.admin.call('POST', '/memberships', {
    id: randomUUID(),
    name: 'Dist Person',
    email: address,
    roles: [role],
    distributorId: distributor,
    // Engineers need a mobile phone (M1-11).
    ...(role === 'distributor_engineer' && { phone: '+91 98000 00002' }),
  });
  expect(added.status, JSON.stringify(added.body)).toBe(201);
  return { distributor, browser: await join(address) };
}

function machineBody(o: Org, overrides: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    modelId: o.model,
    serial: `SN-${randomUUID().slice(0, 8)}`,
    customerId: o.customer.id,
    siteId: o.customer.sites[0],
    ...overrides,
  };
}

async function register(b: Browser, body: Record<string, unknown>) {
  return b.call('POST', '/machines', body);
}

async function passport(b: Browser, id: string) {
  return b.call('GET', `/machines/${id}`);
}

async function version(b: Browser, id: string): Promise<number> {
  const got = await passport(b, id);
  expect(got.status, JSON.stringify(got.body)).toBe(200);
  return got.body['version'] as number;
}

async function auditOf(tenant: string, machine: string) {
  return inTenant<{ action: string; before: unknown; after: unknown }>(
    pools,
    tenant,
    `SELECT action, before, after FROM app.audit_log WHERE entity_id = $1 ORDER BY at, id`,
    [machine],
  );
}

async function timelineOf(tenant: string, machine: string) {
  return (
    await inTenant<{ kind: string; summary: string }>(
      pools,
      tenant,
      `SELECT kind, summary FROM app.machine_activity_events WHERE machine_id = $1 ORDER BY recorded_at, id`,
      [machine],
    )
  ).map((e) => e.kind);
}

let shared: Org;
beforeAll(async () => {
  shared = await org();
}, 60_000);

describe('M2-6 registration (FR-MCH-001, FR-MCH-002, FR-MCH-004)', () => {
  it('FR-MCH-001: staff register a machine with the ID the browser sent; a repeat adds nothing', async () => {
    const body = machineBody(shared, {
      manufactureDate: '2026-01-15',
      installationDate: '2026-03-01',
      configuration: [{ name: 'Firmware', value: '4.2.1' }],
      components: [
        { id: randomUUID(), componentId: shared.component, name: 'Spindle', serial: 'SP-1' },
        { id: randomUUID(), name: 'Coolant pump' },
      ],
    });
    const created = await register(shared.admin, body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body).toMatchObject({ id: body.id, created: true, approvalStatus: 'approved' });
    expect((await register(shared.admin, body)).body).toMatchObject({ created: false });

    const got = await passport(shared.admin, body.id);
    expect(got.body).toMatchObject({
      id: body.id,
      serial: body.serial,
      manufactureDate: '2026-01-15',
      installationDate: '2026-03-01',
      approvalStatus: 'approved',
      lifecycleStatus: 'registered',
      usable: true,
      owner: { id: shared.customer.id, name: 'Sahyadri Packaging' },
      payingCustomer: { id: shared.customer.id, kind: 'owner' },
      configuration: [{ name: 'Firmware', value: '4.2.1' }],
    });
    expect((got.body['components'] as { name: string }[]).map((c) => c.name)).toEqual([
      'Coolant pump',
      'Spindle',
    ]);
    expect((await auditOf(shared.tenant, body.id)).map((a) => a.action)).toEqual([
      'machine.create',
    ]);
    expect(await timelineOf(shared.tenant, body.id)).toEqual(['machine.registered']);
  });

  it('FR-MCH-002: a machine without a serial needs a reason; a component of another model is refused', async () => {
    const neither = await register(shared.admin, machineBody(shared, { serial: null }));
    expect(neither.status).toBe(400);
    const reason = await register(
      shared.admin,
      machineBody(shared, { serial: null, serialMissingReason: 'Plate missing' }),
    );
    expect(reason.status, JSON.stringify(reason.body)).toBe(201);
    const other = await newModel(shared.admin, shared.manufacturer, 'LX');
    const wrong = await register(
      shared.admin,
      machineBody(shared, {
        components: [{ id: randomUUID(), componentId: other.component, name: 'Spindle' }],
      }),
    );
    expect(wrong.status).toBe(404);
  });

  it('FR-MCH-002: the site must belong to the owner or the operator', async () => {
    const other = await newCustomer(shared.admin, 'Other Works');
    const wrong = await register(shared.admin, machineBody(shared, { siteId: other.sites[0] }));
    expect(wrong.status).toBe(400);
    expect(JSON.stringify(wrong.body)).toContain('siteId');
    const asOperator = await register(
      shared.admin,
      machineBody(shared, {
        operatorCustomerId: other.id,
        siteId: other.sites[0],
        payingCustomer: 'operator',
      }),
    );
    expect(asOperator.status, JSON.stringify(asOperator.body)).toBe(201);
    const got = await passport(shared.admin, asOperator.body['id'] as string);
    expect(got.body).toMatchObject({
      operator: { id: other.id },
      payingCustomer: { id: other.id, kind: 'operator' },
    });
  });
});

describe('M2-6 serials (AC-001, D-078)', () => {
  it('AC-001: the same serial is accepted in another tenant and gets another Machine ID', async () => {
    const other = await org();
    const serial = `AC1-${randomUUID().slice(0, 6)}`;
    const a = await register(shared.admin, machineBody(shared, { serial }));
    const b = await register(other.admin, machineBody(other, { serial }));
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    expect(a.body['id']).not.toBe(b.body['id']);
    expect((await passport(other.admin, a.body['id'] as string)).status).toBe(404);
  });

  it('AC-001: the same serial and manufacturer is refused in one tenant, also with other spacing or case', async () => {
    const serial = `ab 12-${randomUUID().slice(0, 4)}`;
    expect((await register(shared.admin, machineBody(shared, { serial }))).status).toBe(201);
    for (const variant of [serial, ` ${serial.toUpperCase()} `, serial.replace(/\s/g, '')]) {
      const again = await register(shared.admin, machineBody(shared, { serial: variant }));
      expect(again.status, variant).toBe(409);
      expect(again.body['message']).toBe(
        'A machine of this manufacturer with this serial number is already registered',
      );
    }
    // Another manufacturer may use the same serial.
    const maker = randomUUID();
    expect(
      (
        await shared.admin.call('POST', '/manufacturers', {
          id: maker,
          name: `M-${maker.slice(0, 6)}`,
        })
      ).status,
    ).toBe(201);
    const { model } = await newModel(shared.admin, maker);
    expect(
      (await register(shared.admin, machineBody(shared, { serial, modelId: model }))).status,
    ).toBe(201);
  });

  it('D-078: a serial of a retired machine stays taken, and the refusal links to that machine', async () => {
    const serial = `RET-${randomUUID().slice(0, 6)}`;
    const first = await register(shared.admin, machineBody(shared, { serial }));
    const id = first.body['id'] as string;
    // Retirement arrives in M2-7; here the machine is retired directly.
    await inTenant(
      pools,
      shared.tenant,
      `UPDATE app.machines SET lifecycle_status = 'retired', retirement_date = '2026-06-30' WHERE id = $1`,
      [id],
    );
    const again = await register(
      shared.admin,
      machineBody(shared, { serial: serial.toLowerCase() }),
    );
    expect(again.status).toBe(409);
    expect(again.body['message']).toBe('This serial belongs to retired machine');
    expect(again.body['details']).toMatchObject({ machineId: id, lifecycleStatus: 'retired' });
  });

  it('FR-MCH-001: correcting a serial keeps the Machine ID; it is never derived from the serial', async () => {
    const created = await register(
      shared.admin,
      machineBody(shared, { serial: 'WRONG-1' + randomUUID().slice(0, 4) }),
    );
    const id = created.body['id'] as string;
    const fixed = `FIXED-${randomUUID().slice(0, 6)}`;
    const patched = await shared.admin.call('PATCH', `/machines/${id}`, {
      version: await version(shared.admin, id),
      serial: fixed,
    });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    const got = await passport(shared.admin, id);
    expect(got.body).toMatchObject({ id, serial: fixed });
    const rows = await inTenant<{ serial_norm: string }>(
      pools,
      shared.tenant,
      'SELECT serial_norm FROM app.machines WHERE id = $1',
      [id],
    );
    expect(rows[0]?.serial_norm).toBe(fixed.toUpperCase());
    expect((await auditOf(shared.tenant, id)).map((a) => a.action)).toContain('machine.update');
  });
});

describe('M2-6 scope (AC-016, D-002, architecture 4.2)', () => {
  it('AC-016: a distributor user sees only machines linked to their own distributor, through the API', async () => {
    const o = await org();
    const a = await distributorUser(o);
    const b = await distributorUser(o);
    const linkedA = machineBody(o, { servicingDistributorId: a.distributor });
    // Sold by B but serviced by A: selling gives B no access (D-002).
    const soldByB = machineBody(o, {
      servicingDistributorId: a.distributor,
      sellingDistributorId: b.distributor,
    });
    const unlinked = machineBody(o);
    for (const body of [linkedA, soldByB, unlinked]) {
      expect((await register(o.admin, body)).status).toBe(201);
    }
    const listA = await a.browser.call('GET', '/machines');
    expect((listA.body['items'] as { id: string }[]).map((m) => m.id).sort()).toEqual(
      [linkedA.id, soldByB.id].sort(),
    );
    expect(listA.body['total']).toBe(2);
    const listB = await b.browser.call('GET', '/machines');
    expect(listB.body['items']).toEqual([]);
    for (const path of ['', '/configuration', '/attachments']) {
      expect((await b.browser.call('GET', `/machines/${soldByB.id}${path}`)).status, path).toBe(
        404,
      );
      expect((await a.browser.call('GET', `/machines/${unlinked.id}${path}`)).status, path).toBe(
        404,
      );
      expect((await a.browser.call('GET', `/machines/${linkedA.id}${path}`)).status, path).toBe(
        200,
      );
    }
    expect((await o.admin.call('GET', '/machines')).body['total']).toBe(3);
  });

  it('architecture 4.2: an engineer sees no machine before work orders exist (404 on any machine)', async () => {
    const o = await org();
    const body = machineBody(o);
    expect((await register(o.admin, body)).status).toBe(201);
    const engineer = await staff(o, ['engineer']);
    const dist = await distributorUser(o, 'distributor_engineer');
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.machine_distributor_links (tenant_id, machine_id, distributor_id) VALUES ($1, $2, $3)`,
      [o.tenant, body.id, dist.distributor],
    );
    for (const b of [engineer, dist.browser]) {
      for (const path of ['', '/configuration', '/attachments']) {
        expect((await b.call('GET', `/machines/${body.id}${path}`)).status, path).toBe(404);
      }
      const list = await b.call('GET', '/machines');
      expect(list.status).toBe(200);
      expect(list.body['items']).toEqual([]);
    }
  });

  it('AC-001: another tenant cannot read a machine', async () => {
    const other = await org();
    const body = machineBody(shared);
    expect((await register(shared.admin, body)).status).toBe(201);
    expect((await passport(other.admin, body.id)).status).toBe(404);
    expect(
      (
        (await other.admin.call('GET', '/machines', undefined)).body['items'] as { id: string }[]
      ).some((m) => m.id === body.id),
    ).toBe(false);
  });

  it('point 5: a contract manager may view but not register; a service manager may register', async () => {
    const contract = await staff(shared, ['contract_manager']);
    const service = await staff(shared, ['service_manager']);
    expect((await contract.call('GET', '/machines')).status).toBe(200);
    expect((await register(contract, machineBody(shared))).status).toBe(403);
    expect((await register(service, machineBody(shared))).status).toBe(201);
  });
});

describe('M2-6 approval (FR-INS-006 approval part, D-077)', () => {
  it('FR-INS-006: a distributor registration waits, linked to their own distributor from the session', async () => {
    const o = await org();
    const a = await distributorUser(o);
    const other = await distributorUser(o);
    const customer = await newCustomer(a.browser, 'Dist Customer');
    const body = machineBody(o, {
      customerId: customer.id,
      siteId: customer.sites[0],
      // Never from request input: ignored for a distributor user.
      servicingDistributorId: other.distributor,
    });
    const created = await register(a.browser, body);
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    expect(created.body['approvalStatus']).toBe('pending');
    const got = await passport(a.browser, body.id);
    expect(got.body).toMatchObject({
      approvalStatus: 'pending',
      usable: false,
      servicingDistributor: { id: a.distributor },
      createdByDistributor: { id: a.distributor },
      canApprove: false,
    });
    expect((await passport(other.browser, body.id)).status).toBe(404);
    // A customer outside the distributor's scope cannot be used.
    const outside = await register(a.browser, machineBody(o));
    expect(outside.status).toBe(404);
    // Distributors cannot approve.
    expect(
      (await a.browser.call('POST', `/machines/${body.id}/approve`, { version: 1 })).status,
    ).toBe(403);
    // The tenant admin approves; then the machine is usable and the distributor can no longer change it.
    const approved = await o.admin.call('POST', `/machines/${body.id}/approve`, {
      version: await version(o.admin, body.id),
    });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    expect((await passport(a.browser, body.id)).body).toMatchObject({
      approvalStatus: 'approved',
      usable: true,
      canChange: false,
    });
    const late = await a.browser.call('PATCH', `/machines/${body.id}`, {
      version: await version(a.browser, body.id),
      commercialRefs: 'INV-1',
    });
    expect(late.status).toBe(403);
    expect(await timelineOf(o.tenant, body.id)).toEqual(['machine.registered', 'machine.approved']);
    expect((await auditOf(o.tenant, body.id)).map((x) => x.action)).toEqual([
      'machine.create',
      'machine.approve',
    ]);
  });

  it('point 8: two approvers at the same moment give one result and one 409', async () => {
    const o = await org();
    const a = await distributorUser(o);
    const customer = await newCustomer(a.browser);
    const body = machineBody(o, { customerId: customer.id, siteId: customer.sites[0] });
    expect((await register(a.browser, body)).status).toBe(201);
    const service = await staff(o, ['service_manager']);
    const v = await version(o.admin, body.id);
    const results = await Promise.all([
      o.admin.call('POST', `/machines/${body.id}/approve`, { version: v }),
      service.call('POST', `/machines/${body.id}/reject`, { version: v, reason: 'Wrong model' }),
    ]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)?.body['code']).toBe('VERSION_CONFLICT');
    const decided = (await auditOf(o.tenant, body.id)).filter(
      (x) => x.action === 'machine.approve' || x.action === 'machine.reject',
    );
    expect(decided).toHaveLength(1);
  });

  it('point 6: a rejected machine is kept; its distributor corrects it and sends it again', async () => {
    const o = await org();
    const a = await distributorUser(o);
    const customer = await newCustomer(a.browser);
    const body = machineBody(o, { customerId: customer.id, siteId: customer.sites[0] });
    expect((await register(a.browser, body)).status).toBe(201);
    const noReason = await o.admin.call('POST', `/machines/${body.id}/reject`, {
      version: await version(o.admin, body.id),
    });
    expect(noReason.status).toBe(400);
    const rejected = await o.admin.call('POST', `/machines/${body.id}/reject`, {
      version: await version(o.admin, body.id),
      reason: 'Serial does not match the plate',
    });
    expect(rejected.status).toBe(200);
    expect((await passport(a.browser, body.id)).body).toMatchObject({
      approvalStatus: 'rejected',
      rejectionReason: 'Serial does not match the plate',
      usable: false,
      canResubmit: true,
    });
    const fixed = await a.browser.call('PATCH', `/machines/${body.id}`, {
      version: await version(a.browser, body.id),
      serial: `${body.serial}-B`,
    });
    expect(fixed.status, JSON.stringify(fixed.body)).toBe(200);
    const again = await a.browser.call('POST', `/machines/${body.id}/resubmit`, {
      version: await version(a.browser, body.id),
    });
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect((await passport(o.admin, body.id)).body).toMatchObject({
      approvalStatus: 'pending',
      rejectionReason: null,
      canApprove: true,
    });
    const audit = await auditOf(o.tenant, body.id);
    expect(audit.map((x) => x.action)).toEqual([
      'machine.create',
      'machine.reject',
      'machine.update',
      'machine.resubmit',
    ]);
    expect(JSON.stringify(audit[3]?.before)).toContain('Serial does not match the plate');
    expect(await timelineOf(o.tenant, body.id)).toEqual([
      'machine.registered',
      'machine.rejected',
      'machine.resubmitted',
    ]);
  });

  it('point 5: a distributor admin cannot change a machine it did not register', async () => {
    const o = await org();
    const a = await distributorUser(o);
    const body = machineBody(o, { servicingDistributorId: a.distributor });
    expect((await register(o.admin, body)).status).toBe(201);
    const change = await a.browser.call('PATCH', `/machines/${body.id}`, {
      version: await version(a.browser, body.id),
      commercialRefs: 'X',
    });
    expect(change.status).toBe(403);
  });
});

// M2-7 answer 2: the operator and payer change only through the ownership endpoints; these
// M2-6 tests moved there with the same expectations.
describe('M2-6 operator, site and paying customer (point 7, D-026, D-077)', () => {
  it('point 7: setting the operator moves the site in the same update; the payer follows by choice', async () => {
    const operator = await newCustomer(shared.admin, 'Operator Co');
    const body = machineBody(shared);
    expect((await register(shared.admin, body)).status).toBe(201);
    const viaPatch = await shared.admin.call('PATCH', `/machines/${body.id}`, {
      version: await version(shared.admin, body.id),
      operatorCustomerId: operator.id,
    });
    expect(viaPatch.status).toBe(400);
    const set = await shared.admin.call('POST', `/machines/${body.id}/operator`, {
      version: await version(shared.admin, body.id),
      operatorCustomerId: operator.id,
      siteId: operator.sites[1],
      reason: 'Leased to the operator',
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const payer = await shared.admin.call('POST', `/machines/${body.id}/paying-customer`, {
      version: await version(shared.admin, body.id),
      payingCustomer: 'operator',
      reason: 'The operator pays for service',
    });
    expect(payer.status, JSON.stringify(payer.body)).toBe(200);
    const rows = await inTenant<{
      operator_customer_id: string;
      site_customer_id: string;
      paying_customer_id: string;
    }>(
      pools,
      shared.tenant,
      `SELECT operator_customer_id::text, site_customer_id::text, paying_customer_id::text
       FROM app.machines WHERE id = $1`,
      [body.id],
    );
    expect(rows[0]).toEqual({
      operator_customer_id: operator.id,
      site_customer_id: operator.id,
      paying_customer_id: operator.id,
    });
  });

  it('point 7: removing the operator needs an owner site, and resets the payer to the owner', async () => {
    const operator = await newCustomer(shared.admin, 'Operator Two');
    const body = machineBody(shared, {
      operatorCustomerId: operator.id,
      siteId: operator.sites[0],
      payingCustomer: 'operator',
    });
    expect((await register(shared.admin, body)).status).toBe(201);
    const withoutSite = await shared.admin.call('POST', `/machines/${body.id}/operator`, {
      version: await version(shared.admin, body.id),
      operatorCustomerId: null,
      reason: 'Lease ended',
    });
    expect(withoutSite.status).toBe(400);
    expect(JSON.stringify(withoutSite.body)).toContain('Choose its new site');
    const removed = await shared.admin.call('POST', `/machines/${body.id}/operator`, {
      version: await version(shared.admin, body.id),
      operatorCustomerId: null,
      siteId: shared.customer.sites[1],
      reason: 'Lease ended',
    });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    const rows = await inTenant<{
      operator_customer_id: string | null;
      site_customer_id: string;
      paying_customer_id: string;
    }>(
      pools,
      shared.tenant,
      `SELECT operator_customer_id::text, site_customer_id::text, paying_customer_id::text
       FROM app.machines WHERE id = $1`,
      [body.id],
    );
    expect(rows[0]).toEqual({
      operator_customer_id: null,
      site_customer_id: shared.customer.id,
      paying_customer_id: shared.customer.id,
    });
    const audit = await auditOf(shared.tenant, body.id);
    expect(JSON.stringify(audit.at(-1)?.before)).toContain(operator.id);
  });
});

describe('M2-6 configuration and components (FR-MCH-004 V1 part, D-078)', () => {
  it('FR-MCH-004: removing an entry hides it, the audit keeps the old value, adding it again restores it', async () => {
    const body = machineBody(shared, {
      configuration: [
        { name: 'Firmware', value: '4.2.1' },
        { name: 'Tool changer', value: '24 slots' },
      ],
    });
    expect((await register(shared.admin, body)).status).toBe(201);
    const empty = await shared.admin.call('PUT', `/machines/${body.id}/configuration`, {
      version: await version(shared.admin, body.id),
      entries: [{ name: 'Firmware', value: '' }],
    });
    expect(empty.status).toBe(400);
    const removed = await shared.admin.call('PUT', `/machines/${body.id}/configuration`, {
      version: await version(shared.admin, body.id),
      entries: [{ name: 'Firmware', value: '4.3.0' }],
    });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(removed.body['entries']).toEqual([{ name: 'Firmware', value: '4.3.0' }]);
    const audit = await auditOf(shared.tenant, body.id);
    expect(audit.at(-1)).toMatchObject({
      action: 'machine.configuration.update',
      before: { Firmware: '4.2.1', 'Tool changer': '24 slots' },
      after: { Firmware: '4.3.0' },
    });
    const restored = await shared.admin.call('PUT', `/machines/${body.id}/configuration`, {
      version: await version(shared.admin, body.id),
      entries: [
        { name: 'Firmware', value: '4.3.0' },
        { name: 'tool changer', value: '32 slots' },
      ],
    });
    expect(restored.body['entries']).toEqual([
      { name: 'Firmware', value: '4.3.0' },
      { name: 'tool changer', value: '32 slots' },
    ]);
    const rows = await inTenant<{ n: number }>(
      pools,
      shared.tenant,
      'SELECT count(*)::int AS n FROM app.machine_configuration WHERE machine_id = $1',
      [body.id],
    );
    expect(rows[0]?.n).toBe(2);
  });

  it('FR-MCH-004: a component is added, then removed with a date and kept in the list', async () => {
    const body = machineBody(shared);
    expect((await register(shared.admin, body)).status).toBe(201);
    const component = randomUUID();
    const added = await shared.admin.call('POST', `/machines/${body.id}/components`, {
      id: component,
      componentId: shared.component,
      name: 'Spindle',
      serial: 'SP-9',
      installedAt: '2026-02-01',
    });
    expect(added.status, JSON.stringify(added.body)).toBe(201);
    const early = await shared.admin.call('PATCH', `/machine-components/${component}`, {
      version: 1,
      removedAt: '2026-01-01',
    });
    expect(early.status).toBe(400);
    const removed = await shared.admin.call('PATCH', `/machine-components/${component}`, {
      version: 1,
      removedAt: '2026-11-30',
    });
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect((await passport(shared.admin, body.id)).body['components']).toMatchObject([
      { id: component, removedAt: '2026-11-30', serial: 'SP-9' },
    ]);
  });
});

describe('M2-6 documents (FR-MCH-004 documents)', () => {
  it('FR-MCH-004: a machine document is downloadable only within the machine scope', async () => {
    const o = await org();
    const a = await distributorUser(o);
    const b = await distributorUser(o);
    const body = machineBody(o, { servicingDistributorId: a.distributor });
    expect((await register(o.admin, body)).status).toBe(201);
    const bytes = Buffer.from('%PDF-1.4\n1 0 obj << >> endobj\n%%EOF\n');
    const fileId = randomUUID();
    const created = await o.admin.call('POST', '/files', {
      id: fileId,
      filename: 'certificate.pdf',
      contentType: 'application/pdf',
      size: bytes.length,
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const put = await fetch((created.body['upload'] as { url: string }).url, {
      method: 'PUT',
      headers: { 'content-type': 'application/pdf' },
      body: bytes,
    });
    expect(put.status).toBe(200);
    expect((await o.admin.call('POST', `/files/${fileId}/complete`)).status).toBe(200);
    const attached = await o.admin.call('POST', `/machines/${body.id}/attachments`, {
      id: randomUUID(),
      fileId,
      category: 'certificate',
      title: 'Test certificate',
    });
    expect(attached.status, JSON.stringify(attached.body)).toBe(201);
    const listed = await a.browser.call('GET', `/machines/${body.id}/attachments`);
    expect((listed.body as unknown as { title: string }[]).map((d) => d.title)).toEqual([
      'Test certificate',
    ]);
    expect((await a.browser.call('GET', `/files/${fileId}`)).status).toBe(200);
    expect((await b.browser.call('GET', `/files/${fileId}`)).status).toBe(404);
    const engineer = await staff(o, ['engineer']);
    expect((await engineer.call('GET', `/files/${fileId}`)).status).toBe(404);
    expect(await timelineOf(o.tenant, body.id)).toEqual([
      'machine.registered',
      'machine.document_added',
    ]);
    const rows = await inTenant<{ customer_id: string }>(
      pools,
      o.tenant,
      'SELECT customer_id::text FROM app.attachments WHERE file_id = $1',
      [fileId],
    );
    expect(rows[0]?.customer_id).toBe(o.customer.id);
  });
});

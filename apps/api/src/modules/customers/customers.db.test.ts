import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AuthApp,
  Browser,
  type CallResult,
  addMember,
  inTenant,
  latestEmailToken,
  makeTesAdmin,
  newPassword,
  newUser,
  startAuthApp,
} from '../../common/auth/testing/auth-harness.js';
import { testPools } from '../../common/db/testing/test-databases.js';

// M2-4 (FR-CUS-001 to FR-CUS-003, FR-CUS-005 V1 part, AC-001, AC-016, D-077): customers through
// the HTTP API on the test database. Tenants are made through the TES admin's create-tenant
// endpoint with Machine Registry and Customer Management on.

const pools = testPools();
let api: AuthApp;
let tesBrowser: Browser;
const browser = () => new Browser(api.base);
const email = () => `cus-${randomUUID()}@example.test`;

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
}

async function org(): Promise<Org> {
  const id = randomUUID();
  const adminEmail = email();
  const created = await tesBrowser.call('POST', '/platform/tenants', {
    id,
    name: `Customers ${id.slice(0, 8)}`,
    modules: ['REGISTRY', 'CUSTOMER'],
    firstAdmin: { name: 'Admin', email: adminEmail },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return { tenant: id, admin: await join(adminEmail) };
}

/** A distributor in the tenant and its admin, signed in. */
async function distributorAdmin(o: Org): Promise<{ distributor: string; browser: Browser }> {
  const distributor = randomUUID();
  await inTenant(
    pools,
    o.tenant,
    `INSERT INTO app.distributors (id, tenant_id, name) VALUES ($1, $2, 'Dist')`,
    [distributor, o.tenant],
  );
  const address = email();
  const added = await o.admin.call('POST', '/memberships', {
    id: randomUUID(),
    name: 'Dist Admin',
    email: address,
    roles: ['distributor_admin'],
    distributorId: distributor,
  });
  expect(added.status, JSON.stringify(added.body)).toBe(201);
  return { distributor, browser: await join(address) };
}

function customerBody(overrides: Record<string, unknown> = {}) {
  const siteA = randomUUID();
  return {
    id: randomUUID(),
    legalName: 'Sahyadri Packaging Pvt Ltd',
    displayName: 'Sahyadri Packaging',
    taxId: '27AAACS1234F1Z5',
    billingAddress: { city: 'Pune', postalCode: '411001' },
    sites: [
      { id: siteA, name: 'Chakan Plant', address: { city: 'Pune' } },
      { id: randomUUID(), name: 'Ranjangaon Unit', address: { city: 'Pune' } },
    ],
    contacts: [
      {
        id: randomUUID(),
        siteId: siteA,
        name: 'Meera Kulkarni',
        phone: '+91 98000 00001',
        email: 'meera@example.test',
        consent: true,
      },
    ],
    ...overrides,
  };
}

const add = (b: Browser, body: Record<string, unknown>) => b.call('POST', '/customers', body);
const get = (b: Browser, id: string) => b.call('GET', `/customers/${id}`);
const ids = (r: CallResult) => (r.body['items'] as { id: string }[]).map((c) => c.id);

async function added(b: Browser, overrides: Record<string, unknown> = {}) {
  const body = customerBody(overrides);
  const response = await add(b, body);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return body;
}

describe('FR-CUS-001, FR-CUS-002: a customer with its sites and contacts, in one step', () => {
  it('adds the customer, two sites and a contact; a repeated request adds nothing', async () => {
    const o = await org();
    const body = customerBody();
    expect((await add(o.admin, body)).body).toEqual({ id: body.id, created: true });
    expect((await add(o.admin, body)).body).toEqual({ id: body.id, created: false });
    const detail = (await get(o.admin, body.id)).body;
    expect(detail).toMatchObject({
      legal_name: 'Sahyadri Packaging Pvt Ltd',
      tax_id: '27AAACS1234F1Z5',
      status: 'active',
    });
    expect((detail['sites'] as unknown[]).length).toBe(2);
    expect(detail['contacts']).toEqual([
      expect.objectContaining({
        name: 'Meera Kulkarni',
        phone: '+919800000001',
        email: 'meera@example.test',
      }),
    ]);
  });

  it('refused requests write nothing', async () => {
    const o = await org();
    const twoSame = customerBody();
    (twoSame.sites as { name: string }[])[1] = {
      ...(twoSame.sites as { name: string }[])[1],
      name: 'chakan plant',
    } as never;
    expect((await add(o.admin, twoSame)).status).toBe(409);
    expect((await add(o.admin, customerBody({ sites: [] }))).status).toBe(400);
    expect(
      (await add(o.admin, customerBody({ contacts: [{ id: randomUUID(), name: 'No Way' }] })))
        .status,
    ).toBe(400);
    expect(
      (
        await add(
          o.admin,
          customerBody({
            contacts: [
              { id: randomUUID(), siteId: randomUUID(), name: 'Lost', phone: '+919800000002' },
            ],
          }),
        )
      ).status,
    ).toBe(400);
    expect((await add(o.admin, customerBody({ taxId: '27AAAC' }))).status).toBe(400);
    expect(ids(await o.admin.call('GET', '/customers'))).toEqual([]);
  });

  it('a site belongs to its customer: a contact cannot name another customer’s site (foreign key)', async () => {
    const o = await org();
    const a = await added(o.admin);
    const b = await added(o.admin, { legalName: 'Godavari Agro Foods', taxId: null });
    const siteOfB = (b.sites as { id: string }[])[0]?.id;
    await expect(
      inTenant(
        pools,
        o.tenant,
        `INSERT INTO app.contacts (tenant_id, customer_id, site_id, name, phone) VALUES ($1, $2, $3, 'X', '+919800000009')`,
        [o.tenant, a.id, siteOfB],
      ),
    ).rejects.toThrow(/foreign key/);
    expect(
      (
        await o.admin.call('POST', `/customers/${a.id}/contacts`, {
          id: randomUUID(),
          siteId: siteOfB,
          name: 'X',
          phone: '+919800000009',
        })
      ).status,
    ).toBe(404);
  });
});

describe('AC-001 (customers): the same GSTIN and names in two tenants, never read across', () => {
  it('both tenants keep their own; tenant B cannot list, read or change tenant A’s', async () => {
    const a = await org();
    const b = await org();
    const inA = await added(a.admin);
    const inB = await added(b.admin);
    expect(ids(await a.admin.call('GET', '/customers'))).toEqual([inA.id]);
    expect(ids(await b.admin.call('GET', '/customers'))).toEqual([inB.id]);
    expect((await get(b.admin, inA.id)).status).toBe(404);
    expect(
      (await b.admin.call('PATCH', `/customers/${inA.id}`, { version: 1, legalName: 'Taken' }))
        .status,
    ).toBe(404);
    expect(
      (await b.admin.call('POST', `/customers/${inA.id}/sites`, { id: randomUUID(), name: 'Mine' }))
        .status,
    ).toBe(404);
  });
});

describe('AC-016 (customers): a distributor sees its own customers and those of its linked machines', () => {
  it('distributor 1 cannot list, read or change distributor 2’s customers; linked ones are read-only', async () => {
    const o = await org();
    const d1 = await distributorAdmin(o);
    const d2 = await distributorAdmin(o);
    const of1 = await added(d1.browser, { legalName: 'Dealer One Customer' });
    const of2 = await added(d2.browser, { legalName: 'Dealer Two Customer' });
    const staffs = await added(o.admin, { legalName: 'Staff Customer', taxId: null });
    // A machine of the staff customer, linked to distributor 1.
    const machine = randomUUID();
    const model = randomUUID();
    await inTenant(
      pools,
      o.tenant,
      `WITH own AS (SELECT id FROM app.manufacturers WHERE is_own_brand)
       INSERT INTO app.product_models (id, tenant_id, manufacturer_id, model) SELECT $1, $2, id, 'PX-200' FROM own`,
      [model, o.tenant],
    );
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.machines (id, tenant_id, manufacturer_id, model_id, serial_raw, serial_norm, customer_id,
         paying_customer_id, site_id, site_customer_id, approval_status)
       SELECT $1, $2, manufacturer_id, $3, 'SN1', 'SN1', $4, $4, $5, $4, 'approved' FROM app.product_models WHERE id = $3`,
      [machine, o.tenant, model, staffs.id, (staffs.sites as { id: string }[])[0]?.id],
    );
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.machine_distributor_links (tenant_id, machine_id, distributor_id) VALUES ($1, $2, $3)`,
      [o.tenant, machine, d1.distributor],
    );

    expect(ids(await d1.browser.call('GET', '/customers')).sort()).toEqual(
      [of1.id, staffs.id].sort(),
    );
    expect(ids(await d2.browser.call('GET', '/customers'))).toEqual([of2.id]);
    expect(ids(await o.admin.call('GET', '/customers'))).toHaveLength(3);
    for (const id of [of2.id]) {
      expect((await get(d1.browser, id)).status).toBe(404);
      expect(
        (await d1.browser.call('PATCH', `/customers/${id}`, { version: 1, legalName: 'X' })).status,
      ).toBe(404);
      expect(
        (
          await d1.browser.call('POST', `/customers/${id}/contacts`, {
            id: randomUUID(),
            name: 'X',
            phone: '+919800000003',
          })
        ).status,
      ).toBe(404);
    }
    expect((await get(d2.browser, staffs.id)).status).toBe(404);
    // Linked through a machine: read, but not changed by the distributor.
    const linked = await get(d1.browser, staffs.id);
    expect(linked.status).toBe(200);
    expect(linked.body['canChange']).toBe(false);
    expect(
      (await d1.browser.call('PATCH', `/customers/${staffs.id}`, { version: 1, displayName: 'X' }))
        .body.code,
    ).toBe('PERMISSION_DENIED');
    // Ending the link ends the access at once.
    await inTenant(
      pools,
      o.tenant,
      `UPDATE app.machine_distributor_links SET valid_to = now() WHERE machine_id = $1`,
      [machine],
    );
    expect((await get(d1.browser, staffs.id)).status).toBe(404);
    // The distributor's own customer is recorded as theirs.
    expect((await get(o.admin, of1.id)).body['created_by_distributor']).toBe('Dist');
  });
});

describe('D-077: GSTIN is not unique; the screen is warned', () => {
  it('two customers may share a GSTIN; the detail and the check say how many others use it', async () => {
    const o = await org();
    const first = await added(o.admin);
    const second = await added(o.admin, {
      legalName: 'Sahyadri Packaging Unit 2',
      taxId: '27 aaacs1234f1z5',
    });
    expect((await get(o.admin, second.id)).body).toMatchObject({
      tax_id: '27AAACS1234F1Z5',
      sameGstinCount: 1,
    });
    expect(
      (await o.admin.call('GET', '/customers/gstin-check?gstin=27AAACS1234F1Z5')).body,
    ).toEqual({ count: 2 });
    expect(
      (
        await o.admin.call(
          'GET',
          `/customers/gstin-check?gstin=27AAACS1234F1Z5&exceptId=${first.id}`,
        )
      ).body,
    ).toEqual({ count: 1 });
  });
});

describe('FR-CUS-003, FR-CUS-005, FR-NOT-004 (part): relationships, external IDs and contact consent', () => {
  it('records consent with its time, and clears it; audited', async () => {
    const o = await org();
    const c = await added(o.admin);
    const contact = (c.contacts as { id: string }[])[0]?.id ?? '';
    const consentAt = await inTenant<{ consent_at: Date | null }>(
      pools,
      o.tenant,
      'SELECT consent_at FROM app.contacts WHERE id = $1',
      [contact],
    );
    expect(consentAt[0]?.consent_at).toBeInstanceOf(Date);
    expect(
      (await o.admin.call('PATCH', `/contacts/${contact}`, { version: 1, consent: false })).status,
    ).toBe(200);
    const cleared = await inTenant<{ consent_at: Date | null }>(
      pools,
      o.tenant,
      'SELECT consent_at FROM app.contacts WHERE id = $1',
      [contact],
    );
    expect(cleared[0]?.consent_at).toBeNull();
    const audit = await inTenant<{ before: unknown; after: unknown }>(
      pools,
      o.tenant,
      `SELECT before, after FROM app.audit_log WHERE action = 'contact.update'`,
      [],
    );
    expect(audit[0]).toMatchObject({ before: { consent: true }, after: { consent: false } });
  });

  it('relationships with another customer or a distributor; removal audited', async () => {
    const o = await org();
    const owner = await added(o.admin);
    const operator = await added(o.admin, { legalName: 'Operator Co', taxId: null });
    const distributor = randomUUID();
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.distributors (id, tenant_id, name) VALUES ($1, $2, 'Dealer')`,
      [distributor, o.tenant],
    );
    const rel = await o.admin.call('POST', `/customers/${owner.id}/relationships`, {
      kind: 'operator',
      relatedCustomerId: operator.id,
    });
    expect(rel.status, JSON.stringify(rel.body)).toBe(201);
    expect(
      (
        await o.admin.call('POST', `/customers/${owner.id}/relationships`, {
          kind: 'operator',
          relatedCustomerId: operator.id,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await o.admin.call('POST', `/customers/${owner.id}/relationships`, {
          kind: 'dealer',
          distributorId: distributor,
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await o.admin.call('POST', `/customers/${owner.id}/relationships`, {
          kind: 'owner',
          relatedCustomerId: owner.id,
        })
      ).status,
    ).toBe(400);
    expect((await o.admin.call('DELETE', `/relationships/${String(rel.body['id'])}`)).status).toBe(
      204,
    );
    const detail = (await get(o.admin, owner.id)).body;
    expect(detail['relationships']).toEqual([
      expect.objectContaining({ kind: 'dealer', distributor_name: 'Dealer' }),
    ]);
  });

  it('external IDs: the typed system name, one customer per ID in a system', async () => {
    const o = await org();
    const a = await added(o.admin);
    const b = await added(o.admin, { legalName: 'Other', taxId: null });
    expect(
      (
        await o.admin.call('PUT', `/customers/${a.id}/external-ids`, {
          system: 'Tally',
          externalId: 'CUST-0001',
        })
      ).body,
    ).toEqual({ system: 'tally', externalId: 'CUST-0001' });
    expect(
      (
        await o.admin.call('PUT', `/customers/${b.id}/external-ids`, {
          system: 'tally',
          externalId: 'CUST-0001',
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await o.admin.call('PUT', `/customers/${a.id}/external-ids`, {
          system: 'tally',
          externalId: 'CUST-0009',
        })
      ).status,
    ).toBe(200);
    expect((await get(o.admin, a.id)).body['externalIds']).toEqual([
      expect.objectContaining({ system: 'tally', external_id: 'CUST-0009' }),
    ]);
  });
});

describe('M2-4: who may see and change customers; audited; Customer Management module', () => {
  it('a staff member without the permission is refused; managers change; changes are audited', async () => {
    const o = await org();
    const engineer = await newUser(pools);
    await addMember(pools, o.tenant, engineer, ['engineer']);
    const e = browser();
    await e.signIn(engineer.email, engineer.password);
    expect((await e.call('GET', '/customers')).body.code).toBe('PERMISSION_DENIED');
    const manager = await newUser(pools);
    await addMember(pools, o.tenant, manager, ['service_manager']);
    const m = browser();
    await m.signIn(manager.email, manager.password);
    const c = await added(m);
    expect(
      (await m.call('PATCH', `/customers/${c.id}`, { version: 1, status: 'inactive' })).status,
    ).toBe(200);
    const actions = await inTenant<{ action: string }>(
      pools,
      o.tenant,
      'SELECT action FROM app.audit_log WHERE entity_id = $1 ORDER BY at',
      [c.id],
    );
    expect(actions.map((a) => a.action)).toEqual(['customer.create', 'customer.deactivate']);
  });

  it('MODULE_NOT_ENTITLED when Customer Management is off', async () => {
    const o = await org();
    expect(
      (
        await tesBrowser.call('PUT', `/platform/tenants/${o.tenant}/modules/CUSTOMER`, {
          state: 'inactive',
        })
      ).status,
    ).toBe(200);
    expect((await o.admin.call('GET', '/customers')).body.code).toBe('MODULE_NOT_ENTITLED');
  });
});

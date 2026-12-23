import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AuthApp,
  Browser,
  type CallResult,
  type TestUser,
  addMember,
  inTenant,
  latestEmailToken,
  makeTesAdmin,
  newPassword,
  newUser,
  startAuthApp,
} from '../../common/auth/testing/auth-harness.js';
import { testPools } from '../../common/db/testing/test-databases.js';

// M2-3 (FR-MCH-002, FR-MCH-004 V1 part, OD-15, D-057): the catalogue through the HTTP API on the
// test database. Tenants are made through the TES admin's create-tenant endpoint, so each test
// tenant is exactly what a real new tenant looks like.

const pools = testPools();
let api: AuthApp;
let tesBrowser: Browser;
const browser = () => new Browser(api.base);
const email = () => `cat-${randomUUID()}@example.test`;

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

/** The invited person accepts as a new account and signs in. */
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
  name: string;
  admin: Browser;
}

/** A tenant made by the TES admin, with Machine Registry on, and its first admin signed in. */
async function org(): Promise<Org> {
  const id = randomUUID();
  const name = `Catalogue ${id.slice(0, 8)}`;
  const adminEmail = email();
  const created = await tesBrowser.call('POST', '/platform/tenants', {
    id,
    name,
    modules: ['REGISTRY', 'CUSTOMER'],
    firstAdmin: { name: 'Admin', email: adminEmail },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return { tenant: id, name, admin: await join(adminEmail) };
}

type Row = Record<string, unknown> & { id: string };
const rows = (r: CallResult) => r.body as unknown as Row[];

async function ownBrand(o: Org): Promise<Row> {
  const list = rows(await o.admin.call('GET', '/manufacturers'));
  const own = list.find((m) => m['is_own_brand'] === true);
  if (!own) throw new Error('no own brand');
  return own;
}

async function model(
  o: Org,
  manufacturerId: string,
  modelName = 'PX-200',
  variant: string | null = null,
) {
  const id = randomUUID();
  const response = await o.admin.call('POST', '/models', {
    id,
    manufacturerId,
    model: modelName,
    variant,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return id;
}

describe('FR-MCH-002, D-057: a new tenant has its own-brand manufacturer and operating hours', () => {
  it('created with the tenant, in the same transaction', async () => {
    const o = await org();
    const makers = rows(await o.admin.call('GET', '/manufacturers'));
    expect(makers).toEqual([
      expect.objectContaining({ name: o.name, is_own_brand: true, active: true }),
    ]);
    const params = rows(await o.admin.call('GET', '/reading-parameters'));
    expect(params).toEqual([
      expect.objectContaining({
        code: 'operating_hours',
        unit: 'h',
        increasing: true,
        active: true,
        model_id: null,
      }),
    ]);
  });

  it('operating hours stay active and increasing; the own brand stays active', async () => {
    const o = await org();
    const hours = rows(await o.admin.call('GET', '/reading-parameters'))[0] as Row;
    for (const change of [{ active: false }, { increasing: false }]) {
      const refused = await o.admin.call('PATCH', `/reading-parameters/${hours.id}`, {
        version: hours['version'],
        ...change,
      });
      expect(refused.status).toBe(409);
    }
    const own = await ownBrand(o);
    expect(
      (
        await o.admin.call('PATCH', `/manufacturers/${own.id}`, {
          version: own['version'],
          active: false,
        })
      ).status,
    ).toBe(409);
    expect(
      (
        await o.admin.call('PATCH', `/reading-parameters/${hours.id}`, {
          version: hours['version'],
          name: 'Running hours',
        })
      ).status,
    ).toBe(200);
  });
});

describe('FR-MCH-002, OD-15: models belong to one manufacturer; names unique per manufacturer', () => {
  it('model name unique per manufacturer, free across manufacturers; components unique per model', async () => {
    const o = await org();
    const own = await ownBrand(o);
    const other = { id: randomUUID(), name: 'Third Party Makes' };
    expect((await o.admin.call('POST', '/manufacturers', other)).status).toBe(201);
    const id = await model(o, own.id, 'PX-200', 'Standard');
    const again = await o.admin.call('POST', '/models', {
      id: randomUUID(),
      manufacturerId: own.id,
      model: 'px-200',
      variant: 'standard',
    });
    expect(again.status).toBe(409);
    expect(again.body.message).toBe('This manufacturer already has a model with this name');
    await model(o, other.id, 'PX-200', 'Standard');
    const component = { id: randomUUID(), name: 'Main motor' };
    expect((await o.admin.call('POST', `/models/${id}/components`, component)).status).toBe(201);
    expect(
      (
        await o.admin.call('POST', `/models/${id}/components`, {
          id: randomUUID(),
          name: 'Main motor',
        })
      ).status,
    ).toBe(409);
    // A repeated request adds nothing.
    expect((await o.admin.call('POST', `/models/${id}/components`, component)).body).toEqual({
      id: component.id,
      created: false,
    });
    const detail = await o.admin.call('GET', `/models/${id}`);
    expect(detail.body).toMatchObject({
      manufacturer_id: own.id,
      model: 'PX-200',
      components: [{ name: 'Main motor' }],
    });
  });

  it('a model cannot point to another tenant’s manufacturer (composite foreign key, and 404 in the API)', async () => {
    const a = await org();
    const b = await org();
    const foreign = await ownBrand(b);
    expect(
      (
        await a.admin.call('POST', '/models', {
          id: randomUUID(),
          manufacturerId: foreign.id,
          model: 'X',
        })
      ).status,
    ).toBe(404);
    await expect(
      inTenant(
        pools,
        a.tenant,
        `INSERT INTO app.product_models (tenant_id, manufacturer_id, model) VALUES ($1, $2, 'X')`,
        [a.tenant, foreign.id],
      ),
    ).rejects.toThrow(/foreign key/);
    // The manufacturer of a model never changes.
    const id = await model(a, (await ownBrand(a)).id);
    const m = (await a.admin.call('GET', `/models/${id}`)).body;
    expect(
      (
        await a.admin.call('PATCH', `/models/${id}`, {
          version: m['version'],
          manufacturerId: foreign.id,
        })
      ).status,
    ).toBe(400);
  });

  it('an inactive manufacturer takes no new models', async () => {
    const o = await org();
    const other = { id: randomUUID(), name: 'Old Maker' };
    await o.admin.call('POST', '/manufacturers', other);
    expect(
      (await o.admin.call('PATCH', `/manufacturers/${other.id}`, { version: 1, active: false }))
        .status,
    ).toBe(200);
    expect(
      (
        await o.admin.call('POST', '/models', {
          id: randomUUID(),
          manufacturerId: other.id,
          model: 'Z',
        })
      ).status,
    ).toBe(409);
  });
});

describe('FR-MCH-004: deactivating a model keeps its machines', () => {
  it('the machine stays on the model; inactive models are listed only when asked', async () => {
    const o = await org();
    const own = await ownBrand(o);
    const id = await model(o, own.id);
    const customer = randomUUID();
    const site = randomUUID();
    const machineId = randomUUID();
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.customers (id, tenant_id, legal_name, display_name) VALUES ($1, $2, 'C', 'C')`,
      [customer, o.tenant],
    );
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.customer_sites (id, tenant_id, customer_id, name) VALUES ($1, $2, $3, 'S')`,
      [site, o.tenant, customer],
    );
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.machines (id, tenant_id, manufacturer_id, model_id, serial_raw, serial_norm, customer_id,
         paying_customer_id, site_id, site_customer_id, approval_status)
       VALUES ($1, $2, $3, $4, 'S1', 'S1', $5, $5, $6, $5, 'approved')`,
      [machineId, o.tenant, own.id, id, customer, site],
    );
    const before = (await o.admin.call('GET', `/models/${id}`)).body;
    expect(before['machines']).toBe(1);
    expect(
      (await o.admin.call('PATCH', `/models/${id}`, { version: before['version'], active: false }))
        .status,
    ).toBe(200);
    const machine = await inTenant<{ model_id: string }>(
      pools,
      o.tenant,
      'SELECT model_id::text AS model_id FROM app.machines WHERE id = $1',
      [machineId],
    );
    expect(machine).toEqual([{ model_id: id }]);
    expect(rows(await o.admin.call('GET', '/models')).map((m) => m.id)).not.toContain(id);
    expect(
      rows(await o.admin.call('GET', '/models?includeInactive=true')).find((m) => m.id === id),
    ).toMatchObject({ active: false, machines: 1 });
  });
});

describe('M2-3: who may change the catalogue', () => {
  it('distributor users and staff without the permission read only; the tenant admin changes it', async () => {
    const o = await org();
    const own = await ownBrand(o);
    const id = await model(o, own.id);
    const distributor = randomUUID();
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.distributors (id, tenant_id, name) VALUES ($1, $2, 'North')`,
      [distributor, o.tenant],
    );
    const distAdminEmail = email();
    expect(
      (
        await o.admin.call('POST', '/memberships', {
          id: randomUUID(),
          name: 'Dist Admin',
          email: distAdminEmail,
          roles: ['distributor_admin'],
          distributorId: distributor,
        })
      ).status,
    ).toBe(201);
    const dist = await join(distAdminEmail);
    const manager: TestUser = await newUser(pools);
    await addMember(pools, o.tenant, manager, ['service_manager', 'management']);
    const m = browser();
    await m.signIn(manager.email, manager.password);
    for (const reader of [dist, m]) {
      expect((await reader.call('GET', '/manufacturers')).status).toBe(200);
      expect((await reader.call('GET', `/models/${id}`)).status).toBe(200);
      expect((await reader.call('GET', '/reading-parameters')).status).toBe(200);
      for (const [method, path, body] of [
        ['POST', '/manufacturers', { id: randomUUID(), name: 'Nope' }],
        ['POST', '/models', { id: randomUUID(), manufacturerId: own.id, model: 'Nope' }],
        ['PATCH', `/models/${id}`, { version: 1, model: 'Nope' }],
        ['POST', `/models/${id}/components`, { id: randomUUID(), name: 'Nope' }],
        [
          'POST',
          '/reading-parameters',
          { id: randomUUID(), code: 'nope', name: 'Nope', unit: 'x' },
        ],
      ] as const) {
        const refused = await reader.call(method, path, body);
        expect(refused.status, `${method} ${path}`).toBe(403);
        expect(refused.body.code).toBe('PERMISSION_DENIED');
      }
    }
  });

  it('the catalogue is part of Machine Registry: MODULE_NOT_ENTITLED when it is off', async () => {
    const o = await org();
    expect(
      (
        await tesBrowser.call('PUT', `/platform/tenants/${o.tenant}/modules/REGISTRY`, {
          state: 'inactive',
        })
      ).status,
    ).toBe(200);
    const off = await o.admin.call('GET', '/manufacturers');
    expect(off.status).toBe(403);
    expect(off.body.code).toBe('MODULE_NOT_ENTITLED');
  });

  it('tenant B cannot list, read or change tenant A’s catalogue', async () => {
    const a = await org();
    const b = await org();
    const id = await model(a, (await ownBrand(a)).id);
    expect(
      rows(await b.admin.call('GET', '/models?includeInactive=true')).map((m) => m.id),
    ).not.toContain(id);
    expect((await b.admin.call('GET', `/models/${id}`)).status).toBe(404);
    expect(
      (await b.admin.call('PATCH', `/models/${id}`, { version: 1, model: 'Taken' })).status,
    ).toBe(404);
  });
});

describe('M2-3: changes are audited, with names', () => {
  it('model, component, manufacturer and parameter changes appear in the audit log', async () => {
    const o = await org();
    const own = await ownBrand(o);
    const id = await model(o, own.id, 'RX-50', 'Mk II');
    await o.admin.call('POST', `/models/${id}/components`, { id: randomUUID(), name: 'Gearbox' });
    const param = {
      id: randomUUID(),
      code: 'spindle_temp',
      name: 'Spindle temperature',
      unit: '°C',
      modelId: id,
    };
    expect((await o.admin.call('POST', '/reading-parameters', param)).status).toBe(201);
    const m = (await o.admin.call('GET', `/models/${id}`)).body;
    expect(
      (await o.admin.call('PATCH', `/models/${id}`, { version: m['version'], variant: 'Mk III' }))
        .status,
    ).toBe(200);
    const stale = await o.admin.call('PATCH', `/models/${id}`, {
      version: m['version'],
      variant: 'Mk IV',
    });
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    const audit = (await o.admin.call('GET', '/audit?pageSize=100')).body['items'] as {
      action: string;
      entity: { name: string | null } | null;
    }[];
    const actions = audit.map((e) => e.action);
    expect(actions).toEqual(
      expect.arrayContaining([
        'product_model.create',
        'component.create',
        'reading_parameter.create',
        'product_model.update',
      ]),
    );
    expect(audit.find((e) => e.action === 'product_model.update')?.entity?.name).toBe(
      'RX-50 Mk III',
    );
    expect(audit.find((e) => e.action === 'reading_parameter.create')?.entity?.name).toBe(
      'Spindle temperature',
    );
  });
});

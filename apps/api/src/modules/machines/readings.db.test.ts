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

// M2-8 (FR-MCH-006 V1 part, FR-MNT-001 hours source, FR-SRV-008 history part; the owner's
// rules 1-6): readings, their review and the machine timeline through the HTTP API.

const pools = testPools();
let api: AuthApp;
let tesBrowser: Browser;
const browser = () => new Browser(api.base);
const email = () => `rdg-${randomUUID()}@example.test`;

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
    name: 'Asha Admin',
    password,
  });
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  expect((await b.signIn(address, password)).status).toBe(200);
  return b;
}

interface Org {
  tenant: string;
  admin: Browser;
  service: Browser;
  machine: string;
  model: string;
  /** Operating hours: increasing, unit h (every new tenant has it). */
  hours: string;
  /** Oil temperature: not increasing, unit °C. */
  temperature: string;
}

async function org(): Promise<Org> {
  const tenant = randomUUID();
  const adminEmail = email();
  const created = await tesBrowser.call('POST', '/platform/tenants', {
    id: tenant,
    name: `Readings ${tenant.slice(0, 8)}`,
    modules: ['REGISTRY', 'CUSTOMER'],
    firstAdmin: { name: 'Admin', email: adminEmail },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const admin = await join(adminEmail);
  const makers = (await admin.call('GET', '/manufacturers')).body as unknown as {
    id: string;
    is_own_brand: boolean;
  }[];
  const model = randomUUID();
  expect(
    (
      await admin.call('POST', '/models', {
        id: model,
        manufacturerId: makers.find((m) => m.is_own_brand)?.id,
        model: `RD-${model.slice(0, 4)}`,
      })
    ).status,
  ).toBe(201);
  const parameters = (await admin.call('GET', '/reading-parameters')).body as unknown as {
    id: string;
    code: string;
  }[];
  const hours = parameters.find((p) => p.code === 'operating_hours')?.id ?? '';
  const temperature = randomUUID();
  expect(
    (
      await admin.call('POST', '/reading-parameters', {
        id: temperature,
        code: `oil_temp_${temperature.slice(0, 4)}`,
        name: 'Oil temperature',
        unit: '°C',
        modelId: model,
      })
    ).status,
  ).toBe(201);
  const customer = randomUUID();
  const site = randomUUID();
  expect(
    (
      await admin.call('POST', '/customers', {
        id: customer,
        legalName: 'Kaveri Plastics Pvt Ltd',
        sites: [{ id: site, name: 'Hosur Plant' }],
      })
    ).status,
  ).toBe(201);
  const machine = randomUUID();
  expect(
    (
      await admin.call('POST', '/machines', {
        id: machine,
        modelId: model,
        serial: `RD-${machine.slice(0, 8)}`,
        customerId: customer,
        siteId: site,
      })
    ).status,
  ).toBe(201);
  return {
    tenant,
    admin,
    service: await staff(tenant, ['service_manager']),
    machine,
    model,
    hours,
    temperature,
  };
}

async function staff(tenant: string, roles: string[]): Promise<Browser> {
  const user = await newUser(pools);
  await addMember(pools, tenant, user, roles);
  const b = browser();
  expect((await b.signIn(user.email, user.password)).status).toBe(200);
  return b;
}

/** An instant `hours` hours before now (or after, when negative), as ISO text. */
const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();

async function read(
  b: Browser,
  o: Org,
  value: number,
  observedAt: string,
  overrides: Record<string, unknown> = {},
) {
  return b.call('POST', `/machines/${o.machine}/readings`, {
    id: randomUUID(),
    parameterId: o.hours,
    value,
    unit: 'h',
    observedAt,
    ...overrides,
  });
}

async function statusOf(b: Browser, o: Org, value: number, observedAt: string) {
  const r = await read(b, o, value, observedAt);
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body['status'] as string;
}

async function actions(o: Org): Promise<string[]> {
  return (
    await inTenant<{ action: string }>(
      pools,
      o.tenant,
      `SELECT action FROM app.audit_log WHERE entity_id = $1 AND action LIKE 'machine_reading.%'
       ORDER BY at, id`,
      [o.machine],
    )
  ).map((r) => r.action);
}

describe('M2-8 recording a reading (rules 1, 4)', () => {
  it("FR-MCH-006: the unit must be the parameter's; more than 5 minutes ahead is refused", async () => {
    const o = await org();
    const wrongUnit = await read(o.admin, o, 10, ago(1), { unit: 'hours' });
    expect(wrongUnit.status).toBe(400);
    expect(wrongUnit.body['message']).toBe('Operating hours is recorded in h');
    expect((await read(o.admin, o, 10, ago(-6 / 60))).status).toBe(400);
    expect((await read(o.admin, o, 10, ago(-4 / 60))).status).toBe(201);
    // A parameter of another model is refused.
    const other = randomUUID();
    const makers = (await o.admin.call('GET', '/manufacturers')).body as unknown as {
      id: string;
    }[];
    const otherModel = randomUUID();
    await o.admin.call('POST', '/models', {
      id: otherModel,
      manufacturerId: makers[0]?.id,
      model: `X-${otherModel.slice(0, 4)}`,
    });
    await o.admin.call('POST', '/reading-parameters', {
      id: other,
      code: `vib_${other.slice(0, 4)}`,
      name: 'Vibration',
      unit: 'mm/s',
      modelId: otherModel,
    });
    expect((await read(o.admin, o, 1, ago(1), { parameterId: other, unit: 'mm/s' })).status).toBe(
      400,
    );
  });

  it('FR-MCH-006: a repeated request adds nothing', async () => {
    const o = await org();
    const body = {
      id: randomUUID(),
      parameterId: o.hours,
      value: 5,
      unit: 'h',
      observedAt: ago(1),
    };
    expect(
      (await o.admin.call('POST', `/machines/${o.machine}/readings`, body)).body,
    ).toMatchObject({
      created: true,
    });
    expect(
      (await o.admin.call('POST', `/machines/${o.machine}/readings`, body)).body,
    ).toMatchObject({
      created: false,
    });
  });

  it('rule 4: an engineer has no machines before work orders and gets 404', async () => {
    const o = await org();
    const engineer = await staff(o.tenant, ['engineer']);
    expect((await read(engineer, o, 10, ago(1))).status).toBe(404);
    expect((await engineer.call('GET', `/machines/${o.machine}/readings`)).status).toBe(404);
    expect((await engineer.call('GET', `/machines/${o.machine}/timeline`)).status).toBe(404);
  });
});

describe('M2-8 increasing readings by observed time (rule 2)', () => {
  it('FR-MNT-001: lower than the accepted reading before, or higher than the one after, waits for review', async () => {
    const o = await org();
    expect(await statusOf(o.admin, o, 1000, ago(48))).toBe('accepted');
    expect(await statusOf(o.admin, o, 1100, ago(24))).toBe('accepted');
    // Entered now but observed between the two: compared with both, by observed time.
    expect(await statusOf(o.admin, o, 1050, ago(36))).toBe('accepted');
    expect(await statusOf(o.admin, o, 1150, ago(30))).toBe('pending_review');
    expect(await statusOf(o.admin, o, 990, ago(40))).toBe('pending_review');
    // The latest lower value waits; a later one is compared with accepted readings only.
    expect(await statusOf(o.admin, o, 900, ago(12))).toBe('pending_review');
    expect(await statusOf(o.admin, o, 1120, ago(6))).toBe('accepted');
  });

  it('FR-MCH-006: a parameter that is not increasing never waits', async () => {
    const o = await org();
    const t = (value: number, at: string) =>
      read(o.admin, o, value, at, { parameterId: o.temperature, unit: '°C' });
    expect((await t(80, ago(2))).body['status']).toBe('accepted');
    expect((await t(-5, ago(1))).body['status']).toBe('accepted');
  });
});

describe('M2-8 review (rules 3, 6)', () => {
  async function waiting(o: Org, by: Browser) {
    await statusOf(o.admin, o, 1000, ago(10));
    const r = await read(by, o, 500, ago(5));
    expect(r.body['status']).toBe('pending_review');
    return r.body['id'] as string;
  }

  it('FR-MCH-006: nobody reviews their own reading; another reviewer accepts with the version', async () => {
    const o = await org();
    const id = await waiting(o, o.admin);
    const own = await o.admin.call('PATCH', `/readings/${id}`, { version: 1, status: 'accepted' });
    expect(own.status).toBe(403);
    const contract = await staff(o.tenant, ['contract_manager']);
    expect(
      (await contract.call('PATCH', `/readings/${id}`, { version: 1, status: 'accepted' })).status,
    ).toBe(403);
    const list = await o.service.call('GET', '/readings');
    expect((list.body['items'] as { id: string }[]).map((r) => r.id)).toEqual([id]);
    const stale = await o.service.call('PATCH', `/readings/${id}`, {
      version: 2,
      status: 'accepted',
    });
    expect(stale.status).toBe(409);
    const accepted = await o.service.call('PATCH', `/readings/${id}`, {
      version: 1,
      status: 'accepted',
    });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    const again = await o.service.call('PATCH', `/readings/${id}`, {
      version: 2,
      status: 'accepted',
    });
    expect(again.status).toBe(409);
    expect(await actions(o)).toEqual([
      'machine_reading.create',
      'machine_reading.create',
      'machine_reading.accept',
    ]);
  });

  it('FR-MCH-006: reject needs a reason; two reviewers at once give one result and one 409', async () => {
    const o = await org();
    const id = await waiting(o, o.service);
    expect(
      (await o.admin.call('PATCH', `/readings/${id}`, { version: 1, status: 'rejected' })).status,
    ).toBe(400);
    const second = await staff(o.tenant, ['tenant_admin']);
    const results = await Promise.all([
      o.admin.call('PATCH', `/readings/${id}`, {
        version: 1,
        status: 'rejected',
        reason: 'Meter replaced; old value',
      }),
      second.call('PATCH', `/readings/${id}`, { version: 1, status: 'accepted' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const rows = await inTenant<{ status: string; review_note: string | null }>(
      pools,
      o.tenant,
      'SELECT status, review_note FROM app.machine_readings WHERE id = $1',
      [id],
    );
    expect(['accepted', 'rejected']).toContain(rows[0]?.status);
  });

  it('rule 2: a rejected reading is never used for comparison', async () => {
    const o = await org();
    const id = await waiting(o, o.service);
    expect(
      (
        await o.admin.call('PATCH', `/readings/${id}`, {
          version: 1,
          status: 'rejected',
          reason: 'Typing mistake',
        })
      ).status,
    ).toBe(200);
    // 600 is above the rejected 500 but below the accepted 1000 before it: still waits.
    expect(await statusOf(o.admin, o, 600, ago(1))).toBe('pending_review');
  });
});

describe('M2-8 timeline (rules 5, 6)', () => {
  it('FR-SRV-008: newest first, paged, filtered by kind and date in the tenant time zone, with names', async () => {
    const o = await org();
    await statusOf(o.admin, o, 1000, ago(10));
    const pendingId = (await read(o.service, o, 900, ago(5))).body['id'] as string;
    await o.admin.call('PATCH', `/readings/${pendingId}`, { version: 1, status: 'accepted' });
    const all = await o.admin.call('GET', `/machines/${o.machine}/timeline`);
    expect(all.status, JSON.stringify(all.body)).toBe(200);
    const items = all.body['items'] as { kind: string; actor: string; summary: string }[];
    expect(items.map((e) => e.kind)).toEqual([
      'reading.accepted',
      'reading.recorded',
      'reading.recorded',
      'machine.registered',
    ]);
    expect(items[0]).toMatchObject({
      actor: 'Asha Admin',
      summary: 'Operating hours: 900 h accepted after review',
    });
    expect(items[1]?.summary).toBe(
      'Operating hours: 900 h waits for review: lower than the earlier reading of 1000 h',
    );
    expect(all.body['timeZone']).toBe('Asia/Kolkata');
    expect(all.body['kinds']).toEqual([
      'machine.registered',
      'reading.accepted',
      'reading.recorded',
    ]);
    const paged = await o.admin.call('GET', `/machines/${o.machine}/timeline?pageSize=2&page=2`);
    expect((paged.body['items'] as { kind: string }[]).map((e) => e.kind)).toEqual([
      'reading.recorded',
      'machine.registered',
    ]);
    expect(paged.body['total']).toBe(4);
    const kind = await o.admin.call('GET', `/machines/${o.machine}/timeline?kind=reading.recorded`);
    expect(kind.body['total']).toBe(2);
    // Dates are days in the tenant's time zone (IST): today has everything, yesterday nothing.
    const today = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() + 5.5 * 3_600_000 - 86_400_000)
      .toISOString()
      .slice(0, 10);
    expect(
      (await o.admin.call('GET', `/machines/${o.machine}/timeline?from=${today}&to=${today}`)).body[
        'total'
      ],
    ).toBe(4);
    expect(
      (await o.admin.call('GET', `/machines/${o.machine}/timeline?to=${yesterday}`)).body['total'],
    ).toBe(0);
  });

  it('rule 5: timeline entries are never edited', async () => {
    const o = await org();
    await expect(
      inTenant(
        pools,
        o.tenant,
        `UPDATE app.machine_activity_events SET summary = 'x' WHERE machine_id = $1`,
        [o.machine],
      ),
    ).rejects.toThrow(/permission denied/);
  });
});

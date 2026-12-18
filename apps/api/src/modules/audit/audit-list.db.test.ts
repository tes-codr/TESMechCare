import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AuthApp,
  Browser,
  type TestUser,
  addMember,
  inTenant,
  makeTesAdmin,
  newTenant,
  newUser,
  startAuthApp,
} from '../../common/auth/testing/auth-harness.js';
import { testPools } from '../../common/db/testing/test-databases.js';

// M1-12 (FR-PLT-005, BRD 15, D-040, D-068 3): audit lists through the HTTP API on the test
// database. Each describe names the M1-12 rule it proves.

const pools = testPools();
let api: AuthApp;
let tes: TestUser;
let tesBrowser: Browser;
const browser = () => new Browser(api.base);

interface Org {
  tenant: string;
  admin: TestUser;
  adminBrowser: Browser;
  adminMembership: string;
}

async function org(name: string): Promise<Org> {
  const tenant = await newTenant(pools, name);
  const admin = await newUser(pools);
  const adminMembership = await addMember(pools, tenant, admin, ['tenant_admin']);
  await inTenant(pools, tenant, 'UPDATE app.memberships SET display_name = $1 WHERE id = $2', [
    `Admin of ${name}`,
    adminMembership,
  ]);
  const adminBrowser = browser();
  expect((await adminBrowser.signIn(admin.email, admin.password)).status).toBe(200);
  return { tenant, admin, adminBrowser, adminMembership };
}

let a: Org;
let b: Org;
let engineerMembership: string;

beforeAll(async () => {
  api = await startAuthApp();
  tes = await newUser(pools);
  await makeTesAdmin(pools, tes.id);
  tesBrowser = browser();
  expect((await tesBrowser.signIn(tes.email, tes.password)).status).toBe(200);
  a = await org(`Audit A ${randomUUID().slice(0, 6)}`);
  b = await org(`Audit B ${randomUUID().slice(0, 6)}`);
  await pools.platform.query(`UPDATE app.tenants SET timezone = 'Asia/Dubai' WHERE id = $1`, [
    a.tenant,
  ]);
  // Entries in each tenant, made through the API.
  const engineer = await newUser(pools);
  engineerMembership = await addMember(pools, a.tenant, engineer, ['engineer']);
  for (const o of [a, b]) {
    const team = { id: randomUUID(), name: `Team of ${o.tenant.slice(0, 6)}` };
    expect((await o.adminBrowser.call('POST', '/teams', team)).status).toBe(201);
  }
  expect(
    (
      await a.adminBrowser.call('POST', `/memberships/${engineerMembership}/suspend`, {
        reason: 'Left the company',
      })
    ).status,
  ).toBe(200);
}, 60_000);

afterAll(async () => {
  await api.close();
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

type Page = {
  items: {
    id: string;
    at: string;
    actor: { id: string | null; name: string };
    action: string;
    entity: { type: string; name: string | null } | null;
    reason: string | null;
    before: unknown;
    after: unknown;
  }[];
  total: number;
  timeZone: string;
  actors: { id: string; name: string }[];
  actions: string[];
};
const page = (body: unknown) => body as Page;

describe('rule 13: a tenant admin sees only their own tenant, with filters and paging, read only', () => {
  it('only tenant A entries for tenant A', async () => {
    const listA = page((await a.adminBrowser.call('GET', '/audit?pageSize=100')).body);
    const listB = page((await b.adminBrowser.call('GET', '/audit?pageSize=100')).body);
    expect(listA.items.map((i) => i.action)).toEqual(
      expect.arrayContaining(['team.create', 'membership.suspend']),
    );
    expect(listB.items.map((i) => i.action)).not.toContain('membership.suspend');
    const idsA = new Set(listA.items.map((i) => i.id));
    expect(listB.items.some((i) => idsA.has(i.id))).toBe(false);
  });

  it('filters by date, person and action, and pages', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    expect(page((await a.adminBrowser.call('GET', `/audit?from=${tomorrow}`)).body).items).toEqual(
      [],
    );
    expect(
      page((await a.adminBrowser.call('GET', `/audit?from=${today}&to=${today}`)).body).total,
    ).toBeGreaterThan(0);
    const byAction = page(
      (await a.adminBrowser.call('GET', '/audit?action=membership.suspend')).body,
    );
    expect(byAction.items.map((i) => i.action)).toEqual(['membership.suspend']);
    const byPerson = page((await a.adminBrowser.call('GET', `/audit?actor=${a.admin.id}`)).body);
    expect(byPerson.items.every((i) => i.actor.id === a.admin.id)).toBe(true);
    expect(byPerson.total).toBeGreaterThan(1);
    const first = page((await a.adminBrowser.call('GET', '/audit?pageSize=1&page=1')).body);
    const second = page((await a.adminBrowser.call('GET', '/audit?pageSize=1&page=2')).body);
    expect(first.items).toHaveLength(1);
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
    expect((await a.adminBrowser.call('GET', '/audit?pageSize=101')).status).toBe(400);
  });

  it('no editing, deleting or export: no such endpoints, and no role can change audit rows', async () => {
    const id = page((await a.adminBrowser.call('GET', '/audit')).body).items[0]?.id ?? '';
    for (const [method, path] of [
      ['PATCH', `/audit/${id}`],
      ['DELETE', `/audit/${id}`],
      ['GET', '/audit/export'],
      ['POST', '/audit'],
    ] as const) {
      expect(
        (await a.adminBrowser.call(method, path, method === 'GET' ? undefined : {})).status,
        `${method} ${path}`,
      ).toBe(404);
    }
    for (const role of ['app', 'auth', 'platform', 'dispatch'] as const) {
      await expect(
        pools[role].query(`UPDATE app.audit_log SET reason = 'x' WHERE id = $1`, [id]),
      ).rejects.toThrow(/permission denied/);
      await expect(
        pools[role].query('DELETE FROM app.audit_log WHERE id = $1', [id]),
      ).rejects.toThrow(/permission denied/);
    }
  });

  it('people without audit.view are refused', async () => {
    const engineer = await newUser(pools);
    await addMember(pools, a.tenant, engineer, ['engineer', 'service_manager']);
    const e = browser();
    await e.signIn(engineer.email, engineer.password);
    expect((await e.call('GET', '/audit')).body.code).toBe('PERMISSION_DENIED');
  });
});

describe('rule 14: names, not IDs; times with the tenant time zone', () => {
  it('shows the actor and the record by name, and the tenant time zone', async () => {
    const list = page((await a.adminBrowser.call('GET', '/audit?action=membership.suspend')).body);
    expect(list.timeZone).toBe('Asia/Dubai');
    expect(list.items[0]).toMatchObject({
      actor: { id: a.admin.id, name: expect.stringContaining('Admin of Audit A') },
      entity: { type: 'membership', name: 'Member' },
      reason: 'Left the company',
    });
    expect(list.actors).toContainEqual({
      id: a.admin.id,
      name: expect.stringContaining('Admin of Audit A'),
    });
    expect(list.actions).toContain('team.create');
  });
});

describe('rule 14: record IDs inside changes are shown as names', () => {
  it('a distributor in before/after is its name, never its ID', async () => {
    const distributor = { id: randomUUID(), name: `Deccan Dealers ${randomUUID().slice(0, 4)}` };
    expect((await a.adminBrowser.call('POST', '/distributors', distributor)).status).toBe(201);
    const person = {
      id: randomUUID(),
      name: 'Dealer Admin',
      email: `dealer-${randomUUID()}@example.test`,
      roles: ['distributor_admin'],
      distributorId: distributor.id,
    };
    expect((await a.adminBrowser.call('POST', '/memberships', person)).status).toBe(201);
    const list = await a.adminBrowser.call('GET', '/audit?action=membership.create');
    const created = page(list.body).items.find((i) => i.entity?.name === 'Dealer Admin');
    expect(created?.after).toMatchObject({
      distributor: distributor.name,
      roles: ['distributor_admin'],
    });
    expect(JSON.stringify(list.body)).not.toContain(distributor.id);
  });
});

/** Writes an entry at a fixed time, as the table owner (no application role may set "at"). */
async function entryAt(tenant: string, at: string, action: string, count = 1): Promise<void> {
  const owner = await pools.owner.connect();
  try {
    await owner.query('BEGIN');
    await owner.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
    await owner.query(
      `INSERT INTO app.audit_log (tenant_id, at, actor_kind, action)
       SELECT $1, $2::timestamptz - make_interval(secs => g), 'system', $3 FROM generate_series(0, $4 - 1) g`,
      [tenant, at, action, count],
    );
    await owner.query('COMMIT');
  } finally {
    owner.release();
  }
}

describe('Part A 1: date filters use the list’s time zone, not UTC', () => {
  it('an entry at 00:30 India time belongs to that India day, in the tenant list and a TES read', async () => {
    // 10 Dec 2026 00:30 in India is 9 Dec 2026 19:00 UTC.
    await entryAt(b.tenant, '2026-12-09T19:00:00Z', 'test.half_past_midnight');
    const on = (day: string) => `from=${day}&to=${day}&action=test.half_past_midnight`;
    expect(page((await b.adminBrowser.call('GET', `/audit?${on('2026-12-10')}`)).body).total).toBe(
      1,
    );
    expect(page((await b.adminBrowser.call('GET', `/audit?${on('2026-12-09')}`)).body).total).toBe(
      0,
    );
    const read = (day: string) =>
      tesBrowser.call('POST', `/platform/tenants/${b.tenant}/audit`, {
        reason: 'Date filter check',
        from: day,
        to: day,
        action: 'test.half_past_midnight',
      });
    expect(page((await read('2026-12-10')).body).total).toBe(1);
    expect(page((await read('2026-12-09')).body).total).toBe(0);
  });
});

describe('Part A 2: a TES read that reaches 1000 entries says so', () => {
  it('truncated only when the read returns its maximum', async () => {
    const big = await org(`Audit Big ${randomUUID().slice(0, 6)}`);
    await entryAt(big.tenant, '2026-12-01T10:00:00Z', 'test.bulk', 1000);
    const full = await tesBrowser.call('POST', `/platform/tenants/${big.tenant}/audit`, {
      reason: 'Volume check',
    });
    expect(full.body['truncated']).toBe(true);
    const small = await tesBrowser.call('POST', `/platform/tenants/${b.tenant}/audit`, {
      reason: 'Volume check',
    });
    expect(small.body['truncated']).toBe(false);
  });
});

describe('rule 15: TES admin platform audit, and a tenant read with a reason that is itself audited', () => {
  it('the platform list shows platform entries with names, not tenant users’ work', async () => {
    const list = page((await tesBrowser.call('GET', '/platform/audit?pageSize=100')).body);
    expect(list.items.length).toBeGreaterThan(0);
    expect(list.items.map((i) => i.action)).not.toContain('team.create');
    const signIn = list.items.find((i) => i.action === 'auth.sign_in' && i.actor.id === tes.id);
    expect(signIn?.actor.name).toBe('Test User');
  });

  it('a reason is required; the read is audited, also when nothing is found, and the tenant admin sees it', async () => {
    for (const reason of [undefined, '', '  ']) {
      const refused = await tesBrowser.call(
        'POST',
        `/platform/tenants/${b.tenant}/audit`,
        reason === undefined ? {} : { reason },
      );
      expect(refused.status).toBe(400);
    }
    const reason = `Support case ${randomUUID().slice(0, 6)}`;
    const nothing = await tesBrowser.call('POST', `/platform/tenants/${b.tenant}/audit`, {
      reason,
      action: 'membership.suspend',
    });
    expect(nothing.status).toBe(200);
    expect(page(nothing.body).items).toEqual([]);
    const seen = page((await b.adminBrowser.call('GET', '/audit?action=audit.read')).body);
    expect(seen.items[0]).toMatchObject({
      action: 'audit.read',
      reason,
      actor: { name: 'TES admin' },
    });
    const platform = page(
      (await tesBrowser.call('GET', '/platform/audit?action=audit.read&pageSize=100')).body,
    );
    expect(platform.items.find((i) => i.reason === reason)?.actor.name).toBe('Test User');
    const found = await tesBrowser.call('POST', `/platform/tenants/${a.tenant}/audit`, {
      reason: 'Customer asked us to check',
    });
    expect(page(found.body).items.map((i) => i.action)).toEqual(
      expect.arrayContaining(['membership.suspend', 'audit.read']),
    );
    expect(page(found.body).timeZone).toBe('Asia/Dubai');
  });

  it('D-068 (3): a tenant admin is refused on platform audit endpoints; a TES admin on the tenant list', async () => {
    expect((await a.adminBrowser.call('GET', '/platform/audit')).body.code).toBe(
      'PERMISSION_DENIED',
    );
    expect(
      (
        await a.adminBrowser.call('POST', `/platform/tenants/${a.tenant}/audit`, {
          reason: 'Myself',
        })
      ).body.code,
    ).toBe('PERMISSION_DENIED');
    expect((await tesBrowser.call('GET', '/audit')).body.code).toBe('PERMISSION_DENIED');
  });
});

describe('rule 16: no list shows a password, token, hash or encrypted value', () => {
  it('values under secret-named fields are hidden in every list, even if stored unredacted', async () => {
    const secrets = {
      password: 'pw-plain-1',
      token_hash: 'hash-plain-2',
      totp_secret_enc: 'enc-plain-3',
      nested: { resetToken: 'tok-plain-4' },
    };
    // Written past the audit helper on purpose, to prove the lists redact again.
    await inTenant(
      pools,
      a.tenant,
      `INSERT INTO app.audit_log (tenant_id, actor_kind, action, before, after)
       VALUES ($1, 'system', 'test.secret_check', $2, $3)`,
      [a.tenant, secrets, { ...secrets, safe: 'visible' }],
    );
    const tenantList = await a.adminBrowser.call('GET', '/audit?action=test.secret_check');
    const tesRead = await tesBrowser.call('POST', `/platform/tenants/${a.tenant}/audit`, {
      reason: 'Secret check',
      action: 'test.secret_check',
    });
    const platformList = await tesBrowser.call('GET', '/platform/audit?pageSize=100');
    for (const response of [tenantList, tesRead, platformList]) {
      const text = JSON.stringify(response.body);
      for (const value of ['pw-plain-1', 'hash-plain-2', 'enc-plain-3', 'tok-plain-4'])
        expect(text).not.toContain(value);
      expect(text).not.toMatch(/request_?id|payload_enc|token_hash"\s*:\s*"[^[]/i);
    }
    expect(page(tenantList.body).items[0]?.after).toMatchObject({
      password: '[REDACTED]',
      safe: 'visible',
      nested: { resetToken: '[REDACTED]' },
    });
    expect(page(tesRead.body).items).toHaveLength(1);
  });
});

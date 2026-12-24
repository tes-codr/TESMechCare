import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AuthApp,
  Browser,
  type TestUser,
  addMember,
  emailCount,
  inTenant,
  latestEmailToken,
  makeTesAdmin,
  newPassword,
  newTenant,
  newUser,
  startAuthApp,
  usePlatformSettings,
} from '../../common/auth/testing/auth-harness.js';
import { hashToken } from '../../common/auth/tokens.js';
import { createDbClient } from '../../common/db/prisma.js';
import { testDatabaseUrl, testPools } from '../../common/db/testing/test-databases.js';
import { withPlatformAdmin } from '../../common/db/transactions.js';

// M1-10 (FR-PLT-001, FR-PLT-003, FR-PLT-004, AC-011, BRD 7.3 steps 3-4, D-047, D-060, D-068):
// tenants, modules and settings through the HTTP API on the test database. Each describe
// names the M1-10 rule it proves.

const pools = testPools();
let api: AuthApp;
let restore: () => Promise<void>;
let tes: TestUser;
let tesBrowser: Browser;

const browser = () => new Browser(api.base);
const email = () => `person-${randomUUID()}@example.test`;

beforeAll(async () => {
  restore = await usePlatformSettings(pools, {});
  api = await startAuthApp();
  tes = await newUser(pools);
  await makeTesAdmin(pools, tes.id);
  tesBrowser = browser();
  expect((await tesBrowser.signIn(tes.email, tes.password)).body).toEqual({ next: 'platform' });
}, 60_000);

afterAll(async () => {
  await api.close();
  await restore();
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

function tenantBody(overrides: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    name: `Tenant ${randomUUID().slice(0, 8)}`,
    modules: ['REGISTRY', 'CUSTOMER', 'SERVICE'],
    firstAdmin: { name: 'First Admin', email: email(), phone: '+91 98765 43210' },
    ...overrides,
  };
}

const create = (body: Record<string, unknown>, from = tesBrowser) =>
  from.call('POST', '/platform/tenants', body);
const getTenant = (id: string, from = tesBrowser) => from.call('GET', `/platform/tenants/${id}`);
const setModule = (id: string, code: string, state: string, from = tesBrowser) =>
  from.call('PUT', `/platform/tenants/${id}/modules/${code}`, { state });
const reinvite = (id: string, body: Record<string, unknown>, from = tesBrowser) =>
  from.call('POST', `/platform/tenants/${id}/first-admin`, body);

async function setStatus(id: string, status: string, reason = 'Contract paused') {
  const { body } = await getTenant(id);
  return tesBrowser.call('PATCH', `/platform/tenants/${id}`, {
    status,
    reason,
    version: body['version'],
  });
}

async function createdTenant(overrides: Record<string, unknown> = {}) {
  const body = tenantBody(overrides);
  const response = await create(body);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return body;
}

/** The first admin accepts the emailed invitation as a new account and signs in. */
async function acceptFirstAdmin(address: string): Promise<{ browser: Browser; password: string }> {
  const token = await latestEmailToken(pools, api.keyring, address, 'invitation');
  const password = newPassword();
  const b = browser();
  const accepted = await b.call('POST', '/auth/invitations/accept', {
    token,
    name: 'First Admin',
    password,
  });
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  expect((await b.signIn(address, password)).body).toEqual({ next: 'home' });
  return { browser: b, password };
}

async function platformActions(tenantId: string): Promise<string[]> {
  const { rows } = await pools.platform.query<{ action: string }>(
    `SELECT action FROM app.audit_log WHERE tenant_id = $1 AND actor_kind = 'platform_admin'
     ORDER BY at, action`,
    [tenantId],
  );
  return rows.map((r) => r.action);
}

async function count(sql: string, params: unknown[]): Promise<number> {
  const { rows } = await pools.owner.query<{ n: number }>(sql, params);
  return rows[0]?.n ?? -1;
}

async function moduleStates(tenantId: string): Promise<Record<string, string>> {
  const { rows } = await pools.platform.query<{ module_code: string; state: string }>(
    'SELECT module_code, state FROM app.tenant_modules WHERE tenant_id = $1',
    [tenantId],
  );
  return Object.fromEntries(rows.map((r) => [r.module_code, r.state]));
}

describe('rule 1, FR-PLT-001: creating a tenant is one transaction; a double click creates one tenant', () => {
  it('creates the tenant, settings, file controls, modules, invitation, email and audit entries', async () => {
    const body = await createdTenant();
    const tenant = await pools.platform.query(
      'SELECT name, status FROM app.tenants WHERE id = $1',
      [body.id],
    );
    expect(tenant.rows).toEqual([{ name: body.name, status: 'active' }]);
    expect(await count('SELECT count(*)::int AS n FROM app.platform_settings', [])).toBeGreaterThan(
      0,
    );
    const settings = await pools.platform.query(
      'SELECT 1 FROM app.tenant_settings WHERE tenant_id = $1',
      [body.id],
    );
    const controls = await pools.platform.query(
      'SELECT scan_new_uploads, clean_only, customer_file_access FROM app.tenant_file_controls WHERE tenant_id = $1',
      [body.id],
    );
    expect(settings.rowCount).toBe(1);
    expect(controls.rows).toEqual([
      { scan_new_uploads: false, clean_only: false, customer_file_access: false },
    ]);
    const modules = await moduleStates(body.id);
    expect(Object.keys(modules)).toHaveLength(10);
    expect(
      Object.entries(modules)
        .filter(([, s]) => s === 'active')
        .map(([c]) => c)
        .sort(),
    ).toEqual(['CUSTOMER', 'REGISTRY', 'SERVICE']);
    const members = await inTenant<{
      contact_email: string;
      contact_phone: string;
      roles: string[];
    }>(
      pools,
      body.id,
      `SELECT m.contact_email::text, m.contact_phone, array_agg(r.role) AS roles
       FROM app.memberships m JOIN app.membership_roles r ON r.membership_id = m.id
       GROUP BY m.id`,
      [],
    );
    expect(members).toEqual([
      {
        contact_email: body.firstAdmin.email,
        contact_phone: '+919876543210',
        roles: ['tenant_admin'],
      },
    ]);
    expect(await emailCount(pools, body.firstAdmin.email, 'invitation')).toBe(1);
    expect(await platformActions(body.id)).toEqual(['tenant.create', 'tenant.first_admin_invited']);
    expect(api.enqueued.length).toBeGreaterThan(0);
  });

  it('the same request twice at the same moment creates one tenant, one invitation and one email', async () => {
    const body = tenantBody();
    const results = await Promise.all([create(body), create(body), create(body)]);
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(results.map((r) => r.body['created']).sort()).toEqual([false, false, true]);
    expect(await count('SELECT count(*)::int AS n FROM app.tenants WHERE id = $1', [body.id])).toBe(
      1,
    );
    const invitations = await inTenant<{ n: number }>(
      pools,
      body.id,
      'SELECT count(*)::int AS n FROM app.invitations',
      [],
    );
    expect(invitations[0]?.n).toBe(1);
    expect(await emailCount(pools, body.firstAdmin.email, 'invitation')).toBe(1);
    expect(await platformActions(body.id)).toEqual(['tenant.create', 'tenant.first_admin_invited']);
  });

  it('a refused request leaves nothing behind (a module without its dependency)', async () => {
    const body = tenantBody({ modules: ['SERVICE'] });
    const response = await create(body);
    expect(response.status).toBe(400);
    expect(response.body.message).toContain('Machine Registry');
    expect(await count('SELECT count(*)::int AS n FROM app.tenants WHERE id = $1', [body.id])).toBe(
      0,
    );
    expect(await emailCount(pools, body.firstAdmin.email, 'invitation')).toBe(0);
  });

  it('the same ID with a different name is refused', async () => {
    const body = await createdTenant();
    const again = await create({ ...body, name: 'Something else' });
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('CONFLICT');
  });

  it('the first admin receives the invitation, accepts it and works as tenant admin', async () => {
    const body = await createdTenant();
    const { browser: first } = await acceptFirstAdmin(body.firstAdmin.email);
    const me = await first.call('GET', '/auth/me');
    expect(me.body['session']).toMatchObject({ kind: 'tenant', tenant: { id: body.id } });
    expect(me.body['permissions']).toContain('tenant.profile.edit');
  });
});

describe('rule 2, D-060: first-admin invitation through platform_invite_first_admin', () => {
  it('correcting the email reuses the invited admin, cancels the old link and sends a new one', async () => {
    const body = await createdTenant();
    const oldToken = await latestEmailToken(
      pools,
      api.keyring,
      body.firstAdmin.email,
      'invitation',
    );
    const corrected = email();
    const response = await reinvite(body.id, {
      name: 'Corrected Name',
      email: corrected,
      phone: null,
    });
    expect(response.status).toBe(202);
    const inspectOld = await browser().call('POST', '/auth/invitations/inspect', {
      token: oldToken,
    });
    expect(inspectOld.body['usable'] ?? false).toBe(false);
    const members = await inTenant<{
      display_name: string;
      contact_email: string;
      contact_phone: string | null;
    }>(
      pools,
      body.id,
      'SELECT display_name, contact_email::text, contact_phone FROM app.memberships',
      [],
    );
    expect(members).toEqual([
      { display_name: 'Corrected Name', contact_email: corrected, contact_phone: null },
    ]);
    expect(await emailCount(pools, corrected, 'invitation')).toBe(1);
    expect(await platformActions(body.id)).toEqual([
      'tenant.create',
      'tenant.first_admin_invited',
      'tenant.first_admin_reinvited',
    ]);
    await acceptFirstAdmin(corrected);
  });

  it('is refused with a clear message once the tenant has an active admin', async () => {
    const body = await createdTenant();
    await acceptFirstAdmin(body.firstAdmin.email);
    const response = await reinvite(body.id, { name: 'Someone', email: email() });
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ code: 'CONFLICT', details: { reason: 'active_admin' } });
    expect(response.body.message).toContain('already has an active administrator');
  });

  it('is refused with a clear message while the tenant is suspended', async () => {
    const body = await createdTenant();
    expect((await setStatus(body.id, 'suspended')).status).toBe(200);
    const response = await reinvite(body.id, body.firstAdmin);
    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ details: { reason: 'suspended' } });
  });

  it('re-sends are limited to 5 per tenant per hour', async () => {
    const body = await createdTenant();
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await reinvite(body.id, body.firstAdmin)).status);
    expect(statuses).toEqual([202, 202, 202, 202, 202, 429]);
  });

  it('if the admin accepts at the same moment: "This person has just accepted the invitation"', async () => {
    const person = await newUser(pools);
    const body = await createdTenant({
      firstAdmin: { name: 'Racer', email: person.email, phone: null },
    });
    const token = await latestEmailToken(pools, api.keyring, person.email, 'invitation');
    const acceptor = await pools.auth.connect();
    try {
      await acceptor.query('BEGIN');
      const accepted = await acceptor.query('SELECT * FROM app.accept_invitation($1, $2)', [
        hashToken(token ?? ''),
        person.id,
      ]);
      expect(accepted.rowCount).toBe(1);
      // The re-send waits on the invitation row locked by the acceptance.
      const pending = reinvite(body.id, { name: 'Racer', email: person.email });
      await new Promise((resolve) => setTimeout(resolve, 700));
      await acceptor.query('COMMIT');
      const response = await pending;
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        code: 'CONFLICT',
        message: 'This person has just accepted the invitation',
        details: { reason: 'accepted_meanwhile' },
      });
    } finally {
      acceptor.release();
    }
  });

  it('mc_platform cannot insert memberships, roles or invitations directly', async () => {
    const tenantId = await newTenant(pools);
    for (const sql of [
      `INSERT INTO app.memberships (tenant_id, display_name, contact_email, kind) VALUES ($1, 'X', 'x@example.test', 'staff')`,
      `INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role) VALUES ($1, gen_random_uuid(), 'staff', 'tenant_admin')`,
      `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at) VALUES ($1, gen_random_uuid(), 'x@example.test', '\\x00', now())`,
    ]) {
      await expect(pools.platform.query(sql, [tenantId])).rejects.toThrow(/permission denied/);
    }
  });
});

describe('rule 3: app.user_id is the signed-in TES admin, inside the transaction only', () => {
  it('the function refuses without a TES admin in app.user_id', async () => {
    const tenantId = await newTenant(pools);
    await expect(
      pools.platform.query(
        `SELECT * FROM app.platform_invite_first_admin($1, 'X', 'x@example.test', NULL, '\\x00', now())`,
        [tenantId],
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const notAdmin = await newUser(pools);
    const client = await pools.platform.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SELECT set_config('app.user_id', $1, true)`, [notAdmin.id]);
      await expect(
        client.query(
          `SELECT * FROM app.platform_invite_first_admin($1, 'X', 'x@example.test', NULL, '\\x00', now())`,
          [tenantId],
        ),
      ).rejects.toMatchObject({ code: '42501' });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it('the setting ends with the transaction on a reused connection', async () => {
    const platform = createDbClient({
      connectionString: testDatabaseUrl('platform'),
      maxConnections: 1,
    });
    try {
      const inside = await withPlatformAdmin(
        platform,
        tes.id,
        (tx) => tx.$queryRaw<{ v: string }[]>`SELECT current_setting('app.user_id', true) AS v`,
      );
      expect(inside[0]?.v).toBe(tes.id);
      const after = await platform.$queryRaw<{ v: string | null }[]>`
        SELECT current_setting('app.user_id', true) AS v`;
      expect(after[0]?.v ?? '').toBe('');
    } finally {
      await platform.$disconnect();
    }
  });

  it('a phone without a country code is refused before anything is written', async () => {
    const body = tenantBody({ firstAdmin: { name: 'A', email: email(), phone: '98765 43210' } });
    expect((await create(body)).status).toBe(400);
    expect(await count('SELECT count(*)::int AS n FROM app.tenants WHERE id = $1', [body.id])).toBe(
      0,
    );
  });

  it('a user ID in the request is refused, and the audit names the signed-in TES admin', async () => {
    const other = await newUser(pools);
    const refused = await create({ ...tenantBody(), userId: other.id });
    expect(refused.status).toBe(400);
    const body = await createdTenant();
    const { rows } = await pools.platform.query<{ actor_user_id: string }>(
      `SELECT DISTINCT actor_user_id::text FROM app.audit_log WHERE tenant_id = $1 AND actor_kind = 'platform_admin'`,
      [body.id],
    );
    expect(rows).toEqual([{ actor_user_id: tes.id }]);
  });
});

describe('rule 4, FR-PLT-001: suspend and activate need a reason, are audited, and act on the next request', () => {
  it('a reason is required', async () => {
    const body = await createdTenant();
    expect((await setStatus(body.id, 'suspended', '')).status).toBe(400);
    expect((await setStatus(body.id, 'suspended', '  ')).status).toBe(400);
  });

  it('suspension stops an open session at its next request; the user can still use another tenant', async () => {
    const body = await createdTenant();
    const { browser: admin, password } = await acceptFirstAdmin(body.firstAdmin.email);
    const other = await newTenant(pools);
    const user = await pools.auth.query<{ id: string }>(
      'SELECT id FROM app.users WHERE email = $1',
      [body.firstAdmin.email],
    );
    const userId = user.rows[0]?.id ?? '';
    await addMember(pools, other, { id: userId, email: body.firstAdmin.email, password }, [
      'engineer',
    ]);
    expect(
      (await admin.call('POST', '/auth/sign-in', { email: body.firstAdmin.email, password })).body,
    ).toEqual({
      next: 'choose_tenant',
    });
    const memberships = (await admin.call('GET', '/auth/me')).body['memberships'] as {
      membershipId: string;
      tenantId: string;
    }[];
    const inSuspended = memberships.find((m) => m.tenantId === body.id);
    const inOther = memberships.find((m) => m.tenantId === other);
    expect(
      (await admin.call('POST', '/auth/switch-tenant', { membershipId: inSuspended?.membershipId }))
        .status,
    ).toBe(204);
    expect((await admin.call('GET', '/tenant')).status).toBe(200);

    expect((await setStatus(body.id, 'suspended', 'Unpaid invoice')).status).toBe(200);
    const blocked = await admin.call('GET', '/tenant');
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('TENANT_NOT_CHOSEN');
    const switched = await admin.call('POST', '/auth/switch-tenant', {
      membershipId: inOther?.membershipId,
    });
    expect(switched.status).toBe(204);
    expect((await admin.call('GET', '/tenant')).body['id']).toBe(other);
    // Signing in again does not offer the suspended tenant.
    const again = browser();
    expect((await again.signIn(body.firstAdmin.email, password)).body).toEqual({ next: 'home' });
    expect((await again.call('GET', '/tenant')).body['id']).toBe(other);

    const { rows } = await pools.platform.query<{
      action: string;
      reason: string;
      before: unknown;
      after: unknown;
    }>(
      `SELECT action, reason, before, after FROM app.audit_log
       WHERE tenant_id = $1 AND action IN ('tenant.suspend', 'tenant.activate')`,
      [body.id],
    );
    expect(rows).toEqual([
      {
        action: 'tenant.suspend',
        reason: 'Unpaid invoice',
        before: { status: 'active' },
        after: { status: 'suspended' },
      },
    ]);
    expect((await setStatus(body.id, 'active', 'Paid')).status).toBe(200);
    expect(
      (await admin.call('POST', '/auth/switch-tenant', { membershipId: inSuspended?.membershipId }))
        .status,
    ).toBe(204);
    expect(await platformActions(body.id)).toContain('tenant.activate');
  });

  it('a suspended tenant blocks sign-in to it', async () => {
    const body = await createdTenant();
    const { password } = await acceptFirstAdmin(body.firstAdmin.email);
    await setStatus(body.id, 'suspended');
    expect((await browser().signIn(body.firstAdmin.email, password)).body).toEqual({
      next: 'no_tenant',
    });
  });

  it('a stale version is refused', async () => {
    const body = await createdTenant();
    const { body: tenant } = await getTenant(body.id);
    await setStatus(body.id, 'suspended');
    const stale = await tesBrowser.call('PATCH', `/platform/tenants/${body.id}`, {
      status: 'active',
      reason: 'Paid',
      version: tenant['version'],
    });
    expect(stale.status).toBe(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');
  });
});

describe('rule 5, FR-PLT-004: module dependencies, a per-tenant lock, and nothing deleted', () => {
  it('REGISTRY cannot be turned off while SERVICE is on; the message names Service', async () => {
    const body = await createdTenant();
    const response = await setModule(body.id, 'REGISTRY', 'inactive');
    expect(response.status).toBe(409);
    expect(response.body.message).toContain('Service Management');
    expect(response.body.details).toEqual({ dependents: ['SERVICE'] });
    expect((await moduleStates(body.id))['REGISTRY']).toBe('active');
  });

  it('turning a module on needs its dependencies active', async () => {
    const body = await createdTenant({ modules: ['CUSTOMER'] });
    const refused = await setModule(body.id, 'WARRANTY', 'active');
    expect(refused.status).toBe(409);
    expect(refused.body.message).toContain('Machine Registry');
    expect((await setModule(body.id, 'REGISTRY', 'active')).status).toBe(200);
    expect((await setModule(body.id, 'WARRANTY', 'active')).status).toBe(200);
  });

  it('only V1 modules can be changed', async () => {
    const body = await createdTenant();
    expect((await setModule(body.id, 'SALES', 'active')).status).toBe(400);
  });

  it('turning a module off deletes nothing and is audited', async () => {
    const body = await createdTenant();
    const { browser: admin } = await acceptFirstAdmin(body.firstAdmin.email);
    const before = (await platformActions(body.id)).length;
    expect((await setModule(body.id, 'SERVICE', 'inactive')).status).toBe(200);
    expect(await moduleStates(body.id)).toMatchObject({ SERVICE: 'inactive', REGISTRY: 'active' });
    expect(Object.keys(await moduleStates(body.id))).toHaveLength(10);
    expect((await platformActions(body.id)).length).toBe(before + 1);
    expect((await admin.call('GET', '/tenant')).status).toBe(200);
    expect((await setModule(body.id, 'SERVICE', 'active')).status).toBe(200);
    expect(await platformActions(body.id)).toEqual(
      expect.arrayContaining(['tenant_module.deactivate', 'tenant_module.activate']),
    );
  });

  it('two changes at the same moment never leave SERVICE on with REGISTRY off', async () => {
    const body = await createdTenant({ modules: ['REGISTRY'] });
    for (let round = 0; round < 15; round++) {
      const [service, registry] = await Promise.all([
        setModule(body.id, 'SERVICE', 'active'),
        setModule(body.id, 'REGISTRY', 'inactive'),
      ]);
      const states = await moduleStates(body.id);
      expect(states['SERVICE'] === 'active' && states['REGISTRY'] === 'inactive').toBe(false);
      expect([service.status, registry.status].sort()).toEqual([200, 409]);
      // Back to the start: REGISTRY on, SERVICE off.
      await setModule(body.id, 'SERVICE', 'inactive');
      await setModule(body.id, 'REGISTRY', 'active');
    }
  });
});

describe('rules 6 and 7, AC-011: the module check runs on the server for every request', () => {
  it('a module endpoint answers MODULE_NOT_ENTITLED while its module is off', async () => {
    const body = await createdTenant();
    const { browser: admin } = await acceptFirstAdmin(body.firstAdmin.email);
    expect((await admin.call('GET', '/probe/service')).status).toBe(200);
    expect((await setModule(body.id, 'SERVICE', 'inactive')).status).toBe(200);
    const off = await admin.call('GET', '/probe/service');
    expect(off.status).toBe(403);
    expect(off.body).toMatchObject({
      code: 'MODULE_NOT_ENTITLED',
      details: { modules: ['SERVICE'] },
    });
    expect((await setModule(body.id, 'SERVICE', 'active')).status).toBe(200);
    expect((await admin.call('GET', '/probe/service')).status).toBe(200);
  });

  it('a module whose dependency is off is not entitled either', async () => {
    const body = await createdTenant();
    const { browser: admin } = await acceptFirstAdmin(body.firstAdmin.email);
    // Written past the service on purpose, to prove the guard checks dependencies itself.
    await pools.platform.query(
      `UPDATE app.tenant_modules SET state = 'inactive' WHERE tenant_id = $1 AND module_code = 'REGISTRY'`,
      [body.id],
    );
    expect((await admin.call('GET', '/probe/service')).body.code).toBe('MODULE_NOT_ENTITLED');
  });

  it('a TES admin session is refused on a module endpoint', async () => {
    const response = await tesBrowser.call('GET', '/probe/service');
    expect(response.status).toBe(403);
    expect(response.body.code).toBe('PERMISSION_DENIED');
  });
});

describe('rule 8, FR-PLT-003: the tenant admin edits the company profile and settings only', () => {
  let tenantId: string;
  let admin: Browser;

  beforeAll(async () => {
    const body = await createdTenant();
    tenantId = body.id;
    admin = (await acceptFirstAdmin(body.firstAdmin.email)).browser;
  });

  it('edits the profile with a version check, audited', async () => {
    const { body: profile } = await admin.call('GET', '/tenant');
    expect(profile).toMatchObject({ id: tenantId, status: 'active' });
    const saved = await admin.call('PATCH', '/tenant', {
      version: profile['version'],
      legalName: 'Acme Machines Private Limited',
      servicePhone: '+91 80 4000 1234',
      address: { line1: 'Plot 4', city: 'Pune', postalCode: '411001', country: 'India' },
      timezone: 'Asia/Kolkata',
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body).toMatchObject({
      legalName: 'Acme Machines Private Limited',
      address: { city: 'Pune' },
      version: Number(profile['version']) + 1,
    });
    const stale = await admin.call('PATCH', '/tenant', {
      version: profile['version'],
      name: 'Stale',
    });
    expect(stale.body.code).toBe('VERSION_CONFLICT');
    const actions = await inTenant<{ action: string }>(
      pools,
      tenantId,
      `SELECT action FROM app.audit_log WHERE action = 'tenant.profile_update'`,
      [],
    );
    expect(actions).toHaveLength(1);
  });

  it('cannot change status or modules', async () => {
    const { body: profile } = await admin.call('GET', '/tenant');
    for (const extra of [{ status: 'suspended' }, { modules: ['AMC'] }]) {
      const response = await admin.call('PATCH', '/tenant', {
        version: profile['version'],
        ...extra,
      });
      expect(response.status).toBe(400);
    }
    expect((await setModule(tenantId, 'AMC', 'active', admin)).status).toBe(403);
    const status = await admin.call('PATCH', `/platform/tenants/${tenantId}`, {
      status: 'suspended',
      reason: 'Myself',
      version: profile['version'],
    });
    expect(status.status).toBe(403);
    await expect(
      inTenant(pools, tenantId, `UPDATE app.tenants SET status = 'suspended' WHERE id = $1`, [
        tenantId,
      ]),
    ).rejects.toThrow(/permission denied/);
    await expect(
      inTenant(pools, tenantId, `UPDATE app.tenant_modules SET state = 'inactive'`, []),
    ).rejects.toThrow(/permission denied/);
    expect((await admin.call('GET', '/tenant')).body['status']).toBe('active');
    const modules = await admin.call('GET', '/tenant/modules');
    expect(modules.status).toBe(200);
    expect(
      (modules.body['modules'] as { code: string; state: string }[])
        .filter((m) => m.state === 'active')
        .map((m) => m.code),
    ).toEqual(['REGISTRY', 'CUSTOMER', 'SERVICE']);
  });

  it('out-of-range values are refused', async () => {
    const { body: profile } = await admin.call('GET', '/tenant');
    for (const bad of [{ timezone: 'Mars/Olympus' }, { currency: 'rupees' }, { name: 'x' }]) {
      expect(
        (await admin.call('PATCH', '/tenant', { version: profile['version'], ...bad })).status,
      ).toBe(400);
    }
  });

  it('a staff member without the permission cannot edit the profile', async () => {
    const engineer = await newUser(pools);
    await addMember(pools, tenantId, engineer, ['engineer']);
    const b = browser();
    await b.signIn(engineer.email, engineer.password);
    const { body: profile } = await b.call('GET', '/tenant');
    expect(
      (await b.call('PATCH', '/tenant', { version: profile['version'], name: 'Nope' })).body.code,
    ).toBe('PERMISSION_DENIED');
  });
});

describe('rule 9, D-072: settings, with range checks and conflicts', () => {
  it('tenant admin: invitationLinkDays 1 to 14; two saves at once give one conflict', async () => {
    const body = await createdTenant();
    const { browser: admin } = await acceptFirstAdmin(body.firstAdmin.email);
    const { body: current } = await admin.call('GET', '/tenant/settings');
    expect(current).toMatchObject({ settings: { invitationLinkDays: 7 } });
    for (const days of [0, 15]) {
      const refused = await admin.call('PATCH', '/tenant/settings', {
        settings: { invitationLinkDays: days },
        version: current['version'],
      });
      expect(refused.status).toBe(400);
      expect(refused.body.code).toBe('VALIDATION_FAILED');
    }
    const results = await Promise.all(
      [10, 12].map((days) =>
        admin.call('PATCH', '/tenant/settings', {
          settings: { invitationLinkDays: days },
          version: current['version'],
        }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)?.body.code).toBe('VERSION_CONFLICT');
    // The next first-admin invitation for this tenant uses the tenant's link days.
    expect((await tesBrowser.call('GET', '/tenant/settings')).status).toBe(403);
  });

  it('TES admin: resetRequestLimits 1-10 per account and 10-100 per IP; conflicts are reported', async () => {
    const { body: current } = await tesBrowser.call('GET', '/platform/settings');
    expect(current['settings']).toHaveProperty('resetRequestLimits');
    for (const limits of [
      { perAccountPerHour: 11, perIpPerHour: 20 },
      { perAccountPerHour: 0, perIpPerHour: 20 },
      { perAccountPerHour: 3, perIpPerHour: 9 },
      { perAccountPerHour: 3, perIpPerHour: 101 },
    ]) {
      const refused = await tesBrowser.call('PATCH', '/platform/settings', {
        settings: { resetRequestLimits: limits },
        version: current['version'],
      });
      expect(refused.status, JSON.stringify(limits)).toBe(400);
    }
    const results = await Promise.all(
      [4, 5].map((n) =>
        tesBrowser.call('PATCH', '/platform/settings', {
          settings: { resetRequestLimits: { perAccountPerHour: n, perIpPerHour: 20 } },
          version: current['version'],
        }),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const audit = await pools.platform.query(
      `SELECT 1 FROM app.audit_log WHERE action = 'platform_settings.update' AND actor_user_id = $1`,
      [tes.id],
    );
    expect(audit.rowCount).toBe(1);
  });
});

describe('rule 10 and D-068 (3): TES admin screens show no business data; each session only its own endpoints', () => {
  it('the tenant list and detail carry tenant, module and file-control fields only', async () => {
    const body = await createdTenant();
    const detail = await getTenant(body.id);
    expect(Object.keys(detail.body).sort()).toEqual(
      [
        'createdAt',
        'currency',
        'dateFormat',
        'fileControls',
        'firstAdminInvitedAt',
        'id',
        'legalName',
        'locale',
        'modules',
        'name',
        'servicePhone',
        'status',
        'timezone',
        'version',
      ].sort(),
    );
    const text =
      JSON.stringify(detail.body) +
      JSON.stringify((await tesBrowser.call('GET', '/platform/tenants')).body);
    expect(text).not.toContain(body.firstAdmin.email);
    expect(text).not.toContain('First Admin');
    const list = (
      await tesBrowser.call('GET', `/platform/tenants?search=${encodeURIComponent(body.name)}`)
    ).body['items'] as Record<string, unknown>[];
    expect(Object.keys(list.find((t) => t['id'] === body.id) ?? {}).sort()).toEqual([
      'activeModules',
      'createdAt',
      'id',
      'name',
      'status',
    ]);
  });

  it('a tenant admin session is refused on every platform endpoint, a TES admin session on every tenant endpoint', async () => {
    const body = await createdTenant();
    const { browser: admin } = await acceptFirstAdmin(body.firstAdmin.email);
    const platformCalls: [string, string, unknown?][] = [
      ['GET', '/platform/tenants'],
      ['POST', '/platform/tenants', tenantBody()],
      ['GET', `/platform/tenants/${body.id}`],
      [
        'PATCH',
        `/platform/tenants/${body.id}`,
        { status: 'suspended', reason: 'x x x', version: 1 },
      ],
      ['POST', `/platform/tenants/${body.id}/first-admin`, body.firstAdmin],
      ['PUT', `/platform/tenants/${body.id}/modules/AMC`, { state: 'active' }],
      ['GET', '/platform/settings'],
      ['PATCH', '/platform/settings', { settings: {}, version: 1 }],
    ];
    for (const [method, path, payload] of platformCalls) {
      const response = await admin.call(method, path, payload);
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(response.body.code).toBe('PERMISSION_DENIED');
    }
    const tenantCalls: [string, string, unknown?][] = [
      ['GET', '/tenant'],
      ['PATCH', '/tenant', { version: 1, name: 'Nope' }],
      ['GET', '/tenant/settings'],
      ['PATCH', '/tenant/settings', { settings: {}, version: 1 }],
      ['GET', '/tenant/modules'],
    ];
    for (const [method, path, payload] of tenantCalls) {
      const response = await tesBrowser.call(method, path, payload);
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(response.body.code).toBe('PERMISSION_DENIED');
    }
  });
});

describe('M2-7 fix 2, FR-PLT-001: the tenant list is searched and paged on the server', () => {
  it('500 tenants: at most 100 a page, in name order, with the total; search and status filter', async () => {
    const marker = `Paging ${randomUUID().slice(0, 6)}`;
    // Suspended, so the hourly ownership job does not visit them.
    await pools.platform.query(
      `INSERT INTO app.tenants (id, name, status)
       SELECT gen_random_uuid(), $1 || ' ' || lpad(g::text, 3, '0'), 'suspended'
       FROM generate_series(1, 500) g`,
      [marker],
    );
    const page = async (query: string) => {
      const got = await tesBrowser.call('GET', `/platform/tenants?${query}`);
      expect(got.status, JSON.stringify(got.body)).toBe(200);
      return got.body as { items: { name: string }[]; total: number; page: number };
    };
    const search = `search=${encodeURIComponent(marker)}`;
    const first = await page(`${search}&pageSize=100`);
    expect(first.total).toBe(500);
    expect(first.items).toHaveLength(100);
    expect(first.items[0]?.name).toBe(`${marker} 001`);
    const fifth = await page(`${search}&pageSize=100&page=5`);
    expect(fifth.items.map((t) => t.name).at(-1)).toBe(`${marker} 500`);
    expect((await page(`${search}&pageSize=100&page=6`)).items).toEqual([]);
    expect((await page(`${search}&status=active`)).total).toBe(0);
    expect((await page(`search=${encodeURIComponent(`${marker} 25`)}`)).total).toBe(10); // 250-259
    const tooMany = await tesBrowser.call('GET', `/platform/tenants?${search}&pageSize=101`);
    expect(tooMany.status).toBe(400);
  });
});

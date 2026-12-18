import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AuthApp,
  Browser,
  type CallResult,
  type TestUser,
  addMember,
  emailCount,
  inTenant,
  latestEmailToken,
  newDistributor,
  newPassword,
  newTenant,
  newUser,
  startAuthApp,
} from '../../common/auth/testing/auth-harness.js';
import { testPools } from '../../common/db/testing/test-databases.js';

// M1-11 (FR-PLT-002, BRD 5, D-002, D-003, D-068, D-072, AC-016 part): people, distributors,
// teams and org units through the HTTP API on the test database. Each describe names the
// M1-11 rule it proves.

const pools = testPools();
let api: AuthApp;
const browser = () => new Browser(api.base);
const email = () => `person-${randomUUID()}@example.test`;

beforeAll(async () => {
  api = await startAuthApp();
}, 60_000);

afterAll(async () => {
  await api.close();
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

interface Org {
  tenant: string;
  admin: TestUser;
  adminBrowser: Browser;
  adminMembership: string;
  distributor: string;
}

/** A tenant with an active tenant admin, signed in, and one distributor. */
async function org(): Promise<Org> {
  const tenant = await newTenant(pools);
  const admin = await newUser(pools);
  const adminMembership = await addMember(pools, tenant, admin, ['tenant_admin']);
  const adminBrowser = browser();
  expect((await adminBrowser.signIn(admin.email, admin.password)).status).toBe(200);
  return {
    tenant,
    admin,
    adminBrowser,
    adminMembership,
    distributor: await newDistributor(pools, tenant),
  };
}

function personBody(overrides: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    name: 'Ravi Kumar',
    email: email(),
    phone: '+91 98765 43210',
    roles: ['engineer'],
    ...overrides,
  };
}

const add = (from: Browser, body: Record<string, unknown>) =>
  from.call('POST', '/memberships', body);
const get = (from: Browser, id: string) => from.call('GET', `/memberships/${id}`);
const list = (from: Browser, query = '') => from.call('GET', `/memberships${query}`);
const suspend = (from: Browser, id: string, reason: string | null = 'Left the company') =>
  from.call('POST', `/memberships/${id}/suspend`, reason === null ? {} : { reason });
const reactivate = (from: Browser, id: string, reason = 'Back from leave') =>
  from.call('POST', `/memberships/${id}/reactivate`, { reason });
const setRoles = (from: Browser, id: string, roles: string[]) =>
  from.call('PUT', `/memberships/${id}/roles`, { roles });

async function added(from: Browser, overrides: Record<string, unknown> = {}) {
  const body = personBody(overrides);
  const response = await add(from, body);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return body;
}

/** The invited person accepts as a new account and signs in. */
async function join(address: string): Promise<Browser> {
  const token = await latestEmailToken(pools, api.keyring, address, 'invitation');
  const password = newPassword();
  const b = browser();
  const accepted = await b.call('POST', '/auth/invitations/accept', {
    token,
    name: 'Joined Person',
    password,
  });
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  expect((await b.signIn(address, password)).status).toBe(200);
  return b;
}

async function actions(tenant: string, entityId: string): Promise<string[]> {
  const rows = await inTenant<{ action: string }>(
    pools,
    tenant,
    'SELECT action FROM app.audit_log WHERE entity_id = $1 ORDER BY at, action',
    [entityId],
  );
  return rows.map((r) => r.action);
}

const items = (r: CallResult) =>
  r.body['items'] as { id: string; state: string; roles: string[] }[];

describe('rule 1, FR-PLT-002: adding a person is one transaction; a double click adds one person', () => {
  it('adds the membership, role, invitation and email, audited', async () => {
    const o = await org();
    const body = await added(o.adminBrowser);
    const person = (await get(o.adminBrowser, body.id)).body;
    expect(person).toMatchObject({
      displayName: 'Ravi Kumar',
      contactEmail: body.email,
      contactPhone: '+919876543210',
      kind: 'staff',
      roles: ['engineer'],
      state: 'invitation_sent',
    });
    expect(await emailCount(pools, body.email, 'invitation')).toBe(1);
    expect(await actions(o.tenant, body.id)).toEqual(['invitation.sent', 'membership.create']);
  });

  it('the same request three times at once adds one person and sends one email', async () => {
    const o = await org();
    const body = personBody();
    const results = await Promise.all([
      add(o.adminBrowser, body),
      add(o.adminBrowser, body),
      add(o.adminBrowser, body),
    ]);
    expect(results.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(results.map((r) => r.body['created']).sort()).toEqual([false, false, true]);
    expect(await emailCount(pools, body.email, 'invitation')).toBe(1);
    const rows = await inTenant(
      pools,
      o.tenant,
      'SELECT 1 FROM app.memberships WHERE contact_email = $1',
      [body.email],
    );
    expect(rows).toHaveLength(1);
  });

  it('one membership per email per tenant; refused requests write nothing', async () => {
    const o = await org();
    const first = await added(o.adminBrowser);
    const again = await add(o.adminBrowser, personBody({ email: first.email }));
    expect(again.status).toBe(409);
    expect(again.body.code).toBe('EMAIL_IN_USE_IN_TENANT');
    const noPhone = personBody({ phone: null });
    expect((await add(o.adminBrowser, noPhone)).status).toBe(400);
    const mixed = personBody({ roles: ['engineer', 'distributor_engineer'] });
    expect((await add(o.adminBrowser, mixed)).status).toBe(400);
    const noDistributor = personBody({ roles: ['distributor_engineer'] });
    expect((await add(o.adminBrowser, noDistributor)).status).toBe(400);
    for (const b of [noPhone, mixed, noDistributor]) {
      expect(await emailCount(pools, b.email, 'invitation')).toBe(0);
    }
  });
});

describe('rule 2: the list shows a clear state, with search, filters and paging', () => {
  it('invitation sent, expired, cancelled, active and suspended', async () => {
    const o = await org();
    const sent = await added(o.adminBrowser, { name: 'Sent Person' });
    const expired = await added(o.adminBrowser, { name: 'Expired Person' });
    const cancelled = await added(o.adminBrowser, { name: 'Cancelled Person' });
    const active = await added(o.adminBrowser, { name: 'Active Person' });
    const suspended = await added(o.adminBrowser, { name: 'Suspended Person' });
    // Expire one link, as time would (owner, inside the tenant).
    const owner = await pools.owner.connect();
    try {
      await owner.query('BEGIN');
      await owner.query(`SELECT set_config('app.tenant_id', $1, true)`, [o.tenant]);
      await owner.query(
        `UPDATE app.invitations SET expires_at = now() - interval '1 minute' WHERE membership_id = $1`,
        [expired.id],
      );
      await owner.query('COMMIT');
    } finally {
      owner.release();
    }
    expect(
      (await o.adminBrowser.call('POST', `/memberships/${cancelled.id}/cancel-invitation`)).status,
    ).toBe(200);
    await join(active.email);
    await join(suspended.email);
    expect((await suspend(o.adminBrowser, suspended.id)).status).toBe(200);

    const states = Object.fromEntries(
      items(await list(o.adminBrowser, '?pageSize=100')).map((p) => [p.id, p.state]),
    );
    expect(states).toMatchObject({
      [sent.id]: 'invitation_sent',
      [expired.id]: 'invitation_expired',
      [cancelled.id]: 'invitation_cancelled',
      [active.id]: 'active',
      [suspended.id]: 'suspended',
    });
    const filtered = await list(o.adminBrowser, '?state=invitation_expired');
    expect(items(filtered).map((p) => p.id)).toEqual([expired.id]);
    const searched = await list(o.adminBrowser, '?search=cancelled%20pers');
    expect(items(searched).map((p) => p.id)).toEqual([cancelled.id]);
    const byEmail = await list(o.adminBrowser, `?search=${encodeURIComponent(sent.email)}`);
    expect(items(byEmail).map((p) => p.id)).toEqual([sent.id]);
  });

  it('pages, and filters by kind, distributor and role', async () => {
    const o = await org();
    for (let i = 0; i < 4; i++) await added(o.adminBrowser);
    const dist = await added(o.adminBrowser, {
      roles: ['distributor_admin'],
      distributorId: o.distributor,
      phone: null,
    });
    const page1 = await list(o.adminBrowser, '?pageSize=2&page=1');
    const page3 = await list(o.adminBrowser, '?pageSize=2&page=3');
    expect(page1.body).toMatchObject({ total: 6, page: 1, pageSize: 2 });
    expect(items(page1)).toHaveLength(2);
    expect(items(page3)).toHaveLength(2);
    expect(page3.body['total']).toBe(6);
    expect(items(await list(o.adminBrowser, '?kind=distributor')).map((p) => p.id)).toEqual([
      dist.id,
    ]);
    expect(
      items(await list(o.adminBrowser, `?distributorId=${o.distributor}`)).map((p) => p.id),
    ).toEqual([dist.id]);
    expect(items(await list(o.adminBrowser, '?role=tenant_admin'))).toHaveLength(1);
    expect((await list(o.adminBrowser, '?pageSize=101')).status).toBe(400);
  });
});

describe('Part A 3: a membership with no invitation at all is "Not invited"', () => {
  it('shows not_invited, can be filtered, and cannot be suspended', async () => {
    const o = await org();
    const id = randomUUID();
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, kind)
       VALUES ($1, $2, 'Never Invited', $3, 'staff')`,
      [id, o.tenant, email()],
    );
    expect((await get(o.adminBrowser, id)).body['state']).toBe('not_invited');
    expect(items(await list(o.adminBrowser, '?state=not_invited')).map((p) => p.id)).toEqual([id]);
    expect((await suspend(o.adminBrowser, id)).status).toBe(409);
  });
});

describe('rule 3: an invited person cannot be suspended; cancel, correct or re-send instead', () => {
  it('suspend is refused; the admin cancels, corrects the email and sends again', async () => {
    const o = await org();
    const body = await added(o.adminBrowser);
    const refused = await suspend(o.adminBrowser, body.id);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ details: { reason: 'invited' } });
    expect(refused.body.message).toContain('Cancel the invitation');
    const cancelled = await o.adminBrowser.call(
      'POST',
      `/memberships/${body.id}/cancel-invitation`,
    );
    expect(cancelled.body['state']).toBe('invitation_cancelled');
    const corrected = email();
    const person = (await get(o.adminBrowser, body.id)).body;
    const patched = await o.adminBrowser.call('PATCH', `/memberships/${body.id}`, {
      version: person['version'],
      contactEmail: corrected,
    });
    expect(patched.status, JSON.stringify(patched.body)).toBe(200);
    expect((await o.adminBrowser.call('POST', `/memberships/${body.id}/invite`)).status).toBe(202);
    expect(await emailCount(pools, corrected, 'invitation')).toBe(1);
    expect((await get(o.adminBrowser, body.id)).body['state']).toBe('invitation_sent');
    expect(await actions(o.tenant, body.id)).toEqual(
      expect.arrayContaining(['invitation.cancelled', 'membership.contact_email_change']),
    );
  });
});

describe('rule 4: the last active tenant admin cannot be suspended or lose the role', () => {
  async function twoAdmins() {
    const o = await org();
    const second = await added(o.adminBrowser, { roles: ['tenant_admin'], phone: null });
    const secondBrowser = await join(second.email);
    return { ...o, second: second.id, secondBrowser };
  }

  async function activeAdmins(tenant: string): Promise<number> {
    const rows = await inTenant<{ n: number }>(
      pools,
      tenant,
      `SELECT count(*)::int AS n FROM app.memberships m JOIN app.membership_roles r
       ON r.membership_id = m.id AND r.role = 'tenant_admin' WHERE m.status = 'active'`,
      [],
    );
    return rows[0]?.n ?? -1;
  }

  it('two admins suspending each other at the same moment leave one active (10 rounds)', async () => {
    for (let round = 0; round < 10; round++) {
      const t = await twoAdmins();
      const [a, b] = await Promise.all([
        suspend(t.adminBrowser, t.second),
        suspend(t.secondBrowser, t.adminMembership),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect([a, b].find((r) => r.status === 409)?.body).toMatchObject({
        details: { reason: 'last_admin' },
      });
      expect(await activeAdmins(t.tenant)).toBe(1);
    }
  });

  it('two admins taking the role from each other at the same moment leave one admin (10 rounds)', async () => {
    for (let round = 0; round < 10; round++) {
      const t = await twoAdmins();
      const [a, b] = await Promise.all([
        setRoles(t.adminBrowser, t.second, ['management']),
        setRoles(t.secondBrowser, t.adminMembership, ['management']),
      ]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect(await activeAdmins(t.tenant)).toBe(1);
    }
  });
});

describe('rule 5, D-068 (4): nobody changes their own roles or suspends or removes themselves', () => {
  it('own roles, own suspension and own reactivation are refused', async () => {
    const o = await org();
    expect((await setRoles(o.adminBrowser, o.adminMembership, ['management'])).body.code).toBe(
      'PERMISSION_DENIED',
    );
    expect((await suspend(o.adminBrowser, o.adminMembership)).body.code).toBe('PERMISSION_DENIED');
    expect((await reactivate(o.adminBrowser, o.adminMembership)).body.code).toBe(
      'PERMISSION_DENIED',
    );
    expect(await actions(o.tenant, o.adminMembership)).not.toContain('membership.suspend');
  });

  it('there is no delete: "remove" is suspend, and the row stays', async () => {
    const o = await org();
    const body = await added(o.adminBrowser);
    expect((await o.adminBrowser.call('DELETE', `/memberships/${body.id}`)).status).toBe(404);
    expect((await get(o.adminBrowser, body.id)).status).toBe(200);
  });
});

describe('rule 6, D-068 (5), AC-016 part: a distributor admin works only within their own distributor', () => {
  let o: Org;
  let other: string;
  let dist: Browser;
  let ownEngineer: string;
  let otherEngineer: string;
  let staff: string;

  beforeAll(async () => {
    o = await org();
    other = await newDistributor(pools, o.tenant);
    const distAdmin = await added(o.adminBrowser, {
      roles: ['distributor_admin'],
      distributorId: o.distributor,
      phone: null,
    });
    dist = await join(distAdmin.email);
    ownEngineer = (
      await added(o.adminBrowser, { roles: ['distributor_engineer'], distributorId: o.distributor })
    ).id;
    otherEngineer = (
      await added(o.adminBrowser, { roles: ['distributor_engineer'], distributorId: other })
    ).id;
    staff = (await added(o.adminBrowser)).id;
  });

  it('lists and reads only its own distributor; others are 404', async () => {
    const ids = items(await list(dist, '?pageSize=100')).map((p) => p.id);
    expect(ids).toContain(ownEngineer);
    expect(ids).not.toContain(otherEngineer);
    expect(ids).not.toContain(staff);
    expect(ids).not.toContain(o.adminMembership);
    for (const id of [otherEngineer, staff, o.adminMembership]) {
      expect((await get(dist, id)).status).toBe(404);
      expect(
        (await dist.call('PATCH', `/memberships/${id}`, { version: 1, displayName: 'X' })).status,
      ).toBe(404);
      expect((await suspend(dist, id)).status).toBe(404);
      expect((await setRoles(dist, id, ['distributor_engineer'])).status).toBe(404);
      expect((await dist.call('POST', `/memberships/${id}/invite`)).status).toBe(404);
    }
    expect(items(await list(dist, `?distributorId=${other}`))).toEqual([]);
  });

  it('adds people only to its own distributor and gives only distributor roles', async () => {
    const own = await added(dist, { roles: ['distributor_engineer'] });
    expect((await get(o.adminBrowser, own.id)).body['distributor']).toMatchObject({
      id: o.distributor,
    });
    expect(
      (await add(dist, personBody({ roles: ['distributor_engineer'], distributorId: other })))
        .status,
    ).toBe(404);
    expect((await add(dist, personBody({ roles: ['engineer'] }))).body.code).toBe(
      'PERMISSION_DENIED',
    );
    expect((await setRoles(dist, ownEngineer, ['distributor_admin'])).status).toBe(200);
  });

  it('edits name, contact email and phone of its own people, but cannot move them', async () => {
    const person = (await get(dist, ownEngineer)).body;
    const edited = await dist.call('PATCH', `/memberships/${ownEngineer}`, {
      version: person['version'],
      displayName: 'Renamed',
      contactPhone: '+919811122233',
    });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    const moved = await dist.call('PATCH', `/memberships/${ownEngineer}`, {
      version: edited.body['version'],
      distributorId: other,
    });
    expect(moved.body.code).toBe('PERMISSION_DENIED');
  });

  it('can suspend its own people, but only the tenant admin can reactivate', async () => {
    const engineer = await added(dist, { roles: ['distributor_engineer'] });
    await join(engineer.email);
    expect((await suspend(dist, engineer.id)).status).toBe(200);
    expect((await reactivate(dist, engineer.id)).body.code).toBe('PERMISSION_DENIED');
    expect((await reactivate(o.adminBrowser, engineer.id)).status).toBe(200);
  });

  it('tenant B cannot list, read or change tenant A people', async () => {
    const b = await org();
    expect(items(await list(b.adminBrowser, '?pageSize=100')).map((p) => p.id)).not.toContain(
      ownEngineer,
    );
    for (const id of [ownEngineer, staff]) {
      expect((await get(b.adminBrowser, id)).status).toBe(404);
      expect((await suspend(b.adminBrowser, id)).status).toBe(404);
      expect(
        (await b.adminBrowser.call('PATCH', `/memberships/${id}`, { version: 1, displayName: 'X' }))
          .status,
      ).toBe(404);
    }
  });
});

describe('rule 7: only the tenant admin creates or edits distributors, teams and org units, or moves a person', () => {
  it('others are refused; the tenant admin succeeds, audited', async () => {
    const o = await org();
    const manager = await newUser(pools);
    await addMember(pools, o.tenant, manager, ['management', 'service_manager']);
    const m = browser();
    await m.signIn(manager.email, manager.password);
    const distAdmin = await added(o.adminBrowser, {
      roles: ['distributor_admin'],
      distributorId: o.distributor,
      phone: null,
    });
    const d = await join(distAdmin.email);
    const bodies = {
      '/distributors': { id: randomUUID(), name: 'North' },
      '/teams': { id: randomUUID(), name: 'Pune team' },
      '/org-units': { id: randomUUID(), name: 'Pune', type: 'branch' },
    };
    for (const [path, body] of Object.entries(bodies)) {
      expect((await m.call('POST', path, body)).body.code, path).toBe('PERMISSION_DENIED');
      expect((await d.call('POST', path, body)).body.code, path).toBe('PERMISSION_DENIED');
      expect((await m.call('GET', path)).status, path).toBe(200);
      expect((await d.call('GET', path)).status, path).toBe(403);
      const created = await o.adminBrowser.call('POST', path, body);
      expect(created.status, path).toBe(201);
    }
    expect(await actions(o.tenant, bodies['/teams'].id)).toEqual(['team.create']);

    const engineer = await added(o.adminBrowser, {
      roles: ['distributor_engineer'],
      distributorId: o.distributor,
    });
    const person = (await get(o.adminBrowser, engineer.id)).body;
    const moved = await o.adminBrowser.call('PATCH', `/memberships/${engineer.id}`, {
      version: person['version'],
      distributorId: bodies['/distributors'].id,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body['distributor']).toMatchObject({ id: bodies['/distributors'].id });
    expect(await actions(o.tenant, engineer.id)).toContain('membership.distributor_change');
  });

  it('team members: staff of this tenant only', async () => {
    const o = await org();
    const team = { id: randomUUID(), name: 'Service team' };
    await o.adminBrowser.call('POST', '/teams', team);
    const staff = await added(o.adminBrowser);
    const set = await o.adminBrowser.call('PUT', `/teams/${team.id}/members`, {
      membershipIds: [staff.id, o.adminMembership],
      version: 1,
    });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const listed = (await o.adminBrowser.call('GET', '/teams')).body as unknown as {
      members: unknown[];
    }[];
    expect(listed[0]?.members).toHaveLength(2);
    const b = await org();
    const foreign = await added(b.adminBrowser);
    expect(
      (
        await o.adminBrowser.call('PUT', `/teams/${team.id}/members`, {
          membershipIds: [foreign.id],
          version: 2,
        })
      ).status,
    ).toBe(404);
  });
});

describe('rule 8: deactivating a distributor stops its users at their next request and changes no membership', () => {
  it('deactivate, other tenants unaffected, reactivate restores', async () => {
    const o = await org();
    const distAdmin = await added(o.adminBrowser, {
      roles: ['distributor_admin'],
      distributorId: o.distributor,
      phone: null,
    });
    const d = await join(distAdmin.email);
    expect((await list(d)).status).toBe(200);
    // The same person also works in another tenant.
    const otherTenant = await newTenant(pools);
    const user = await pools.auth.query<{ id: string }>(
      'SELECT id FROM app.users WHERE email = $1',
      [distAdmin.email],
    );
    await addMember(
      pools,
      otherTenant,
      { id: user.rows[0]?.id ?? '', email: distAdmin.email, password: '' },
      ['engineer'],
    );

    const patch = (status: string, reason?: string) =>
      o.adminBrowser.call('PATCH', `/distributors/${o.distributor}`, {
        version: currentVersion,
        status,
        ...(reason !== undefined && { reason }),
      });
    let currentVersion = 1;
    expect((await patch('inactive')).status).toBe(400); // a reason is needed
    const off = await patch('inactive', 'Contract ended');
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    currentVersion = Number(off.body['version']);

    const blocked = await list(d);
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('TENANT_NOT_CHOSEN');
    const status = await inTenant<{ status: string }>(
      pools,
      o.tenant,
      'SELECT status FROM app.memberships WHERE id = $1',
      [distAdmin.id],
    );
    expect(status).toEqual([{ status: 'active' }]);
    const memberships = (await d.call('GET', '/auth/me')).body['memberships'] as {
      membershipId: string;
      tenantId: string;
    }[];
    expect(memberships.map((m) => m.tenantId)).toEqual([otherTenant]);
    const inOther = memberships[0]?.membershipId;
    expect((await d.call('POST', '/auth/switch-tenant', { membershipId: inOther })).status).toBe(
      204,
    );

    expect((await patch('active', 'New contract')).status).toBe(200);
    expect(
      (await d.call('POST', '/auth/switch-tenant', { membershipId: distAdmin.id })).status,
    ).toBe(204);
    expect((await list(d)).status).toBe(200);
    expect(await actions(o.tenant, o.distributor)).toEqual([
      'distributor.deactivate',
      'distributor.reactivate',
    ]);
  });
});

describe('rule 9: an org unit cannot be placed under itself or one of its own units', () => {
  it('refuses loops, allows valid moves', async () => {
    const o = await org();
    const unit = async (name: string, parentId: string | null) => {
      const id = randomUUID();
      expect(
        (await o.adminBrowser.call('POST', '/org-units', { id, name, type: 'branch', parentId }))
          .status,
      ).toBe(201);
      return id;
    };
    const top = await unit('Top', null);
    const middle = await unit('Middle', top);
    const bottom = await unit('Bottom', middle);
    const move = (id: string, parentId: string | null, version = 1) =>
      o.adminBrowser.call('PATCH', `/org-units/${id}`, { version, parentId });
    for (const [id, parent] of [
      [top, top],
      [top, bottom],
      [top, middle],
      [middle, bottom],
    ] as const) {
      const refused = await move(id, parent);
      expect(refused.status, `${id} under ${parent}`).toBe(409);
      expect(refused.body).toMatchObject({ details: { reason: 'cycle' } });
    }
    expect((await move(bottom, top)).status).toBe(200);
    expect((await move(middle, null)).status).toBe(200);
  });
});

describe('rule 10: suspend, reactivate and role changes are audited with before and after; reasons required', () => {
  it('writes before, after and reason', async () => {
    const o = await org();
    const body = await added(o.adminBrowser);
    await join(body.email);
    expect((await suspend(o.adminBrowser, body.id, null)).status).toBe(400);
    expect((await suspend(o.adminBrowser, body.id, ' ')).status).toBe(400);
    expect((await suspend(o.adminBrowser, body.id, 'On long leave')).status).toBe(200);
    expect((await reactivate(o.adminBrowser, body.id, 'Returned')).status).toBe(200);
    expect((await setRoles(o.adminBrowser, body.id, ['engineer', 'service_manager'])).status).toBe(
      200,
    );
    const rows = await inTenant<{
      action: string;
      reason: string | null;
      before: unknown;
      after: unknown;
    }>(
      pools,
      o.tenant,
      `SELECT action, reason, before, after FROM app.audit_log
       WHERE entity_id = $1 AND action IN ('membership.suspend', 'membership.reactivate', 'membership.roles_change')
       ORDER BY at`,
      [body.id],
    );
    expect(rows).toEqual([
      {
        action: 'membership.suspend',
        reason: 'On long leave',
        before: { status: 'active' },
        after: { status: 'suspended' },
      },
      {
        action: 'membership.reactivate',
        reason: 'Returned',
        before: { status: 'suspended' },
        after: { status: 'active' },
      },
      {
        action: 'membership.roles_change',
        reason: null,
        before: { roles: ['engineer'] },
        after: { roles: ['engineer', 'service_manager'] },
      },
    ]);
  });
});

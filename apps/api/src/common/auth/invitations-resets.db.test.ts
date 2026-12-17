import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testPools } from '../db/testing/test-databases.js';
import { InvitationsService } from '../../modules/platform/invitations.service.js';
import { FORGOT_MINIMUM_MS } from './account-links.service.js';
import { AuthService } from './auth.service.js';
import {
  type AuthApp,
  Browser,
  type CallResult,
  type TestUser,
  addInvitedMember,
  addMember,
  auditTextSince,
  emailCount,
  inTenant,
  latestEmailToken,
  makeTesAdmin,
  newDistributor,
  newPassword,
  newTenant,
  newUser,
  startAuthApp,
  usePlatformSettings,
} from './testing/auth-harness.js';

// M1-8 (D-072): invitations and password reset, through the HTTP API on the test database.
// Each describe names the rule it proves, numbered as in the M1-8 instructions (C = plan
// rules, B = changes). Small limits: 3 reset requests per account and 10 per IP address per
// hour (also 10 failed link tokens per IP address), 3 sign-in failures per account.

const pools = testPools();
let api: AuthApp;
let restore: () => Promise<void>;
let tenant: string;
let admin: TestUser;
let adminBrowser: Browser;

const browser = (ip?: string) => new Browser(api.base, ip);
const email = () => `person-${randomUUID()}@example.test`;
const comparable = (r: CallResult) => ({
  status: r.status,
  body: { ...r.body, requestId: '<id>' },
});

beforeAll(async () => {
  restore = await usePlatformSettings(pools, {
    resetRequestLimits: { perAccountPerHour: 3, perIpPerHour: 10 },
    signInLimits: {
      accountFailures: 3,
      ipFailures: 50,
      windowMinutes: 15,
      lockMinutes: [1, 2, 15],
    },
  });
  api = await startAuthApp();
  tenant = await newTenant(pools, 'Invite Tenant');
  admin = await newUser(pools);
  await addMember(pools, tenant, admin, ['tenant_admin']);
  adminBrowser = browser();
  expect((await adminBrowser.signIn(admin.email, admin.password)).status).toBe(200);
}, 60_000);

afterAll(async () => {
  await api.close();
  await restore();
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

const invite = (membershipId: string, from = adminBrowser) =>
  from.call('POST', `/memberships/${membershipId}/invite`);
const inspect = (token: string, b = browser()) =>
  b.call('POST', '/auth/invitations/inspect', { token });
const accept = (token: string, extra: Record<string, string> = {}, b = browser()) =>
  b.call('POST', '/auth/invitations/accept', { token, ...extra });
const forgot = (address: string, b = browser()) =>
  b.call('POST', '/auth/password/forgot', { email: address });
const reset = (token: string, password: string, b = browser()) =>
  b.call('POST', '/auth/password/reset', { token, newPassword: password });

async function invited(address = email(), roles = ['engineer']) {
  const membershipId = await addInvitedMember(pools, tenant, address, roles);
  expect((await invite(membershipId)).status).toBe(202);
  const token = await latestEmailToken(pools, api.keyring, address, 'invitation');
  if (!token) throw new Error('no invitation email');
  return { membershipId, token, address };
}

async function resetToken(address: string): Promise<string> {
  const token = await latestEmailToken(pools, api.keyring, address, 'password_reset');
  if (!token) throw new Error('no reset email');
  return token;
}

async function openInvitations(membershipId: string): Promise<number> {
  const rows = await inTenant<{ n: number }>(
    pools,
    tenant,
    'SELECT count(*)::int AS n FROM app.invitations WHERE membership_id = $1 AND accepted_at IS NULL AND cancelled_at IS NULL',
    [membershipId],
  );
  return rows[0]?.n ?? -1;
}

describe('C1: tokens and links', () => {
  it('opening a link changes nothing: no endpoint takes a token in a path or query string', async () => {
    const { token } = await invited();
    for (const path of [
      `/auth/invitations/accept?token=${token}`,
      `/auth/invitations/${token}/accept`,
      `/auth/password/reset?token=${token}`,
    ]) {
      expect((await browser().call('GET', path)).status).toBe(404);
    }
    expect((await inspect(token)).status).toBe(200); // still usable
  });

  it('the queued email holds only the token, never a URL from the request; links come from APP_URL in the worker', async () => {
    const user = await newUser(pools);
    await browser().call(
      'POST',
      '/auth/password/forgot',
      { email: user.email },
      { headers: { host: 'evil.example.test' } },
    );
    const { rows } = await pools.auth.query<{
      id: string;
      payload_enc: Buffer;
      payload_key_id: string;
    }>(
      `SELECT id, payload_enc, payload_key_id FROM app.auth_email_outbox WHERE to_email = $1 AND kind = 'password_reset'`,
      [user.email],
    );
    const { payloadAad } = await import('../auth-email/keyring.js');
    const row = rows[0];
    if (!row) throw new Error('no email');
    const payload = JSON.parse(
      api.keyring
        .decrypt(
          row.payload_key_id,
          row.payload_enc,
          payloadAad({ id: row.id, kind: 'password_reset', toEmail: user.email }),
        )
        .toString(),
    ) as Record<string, unknown>;
    expect(Object.keys(payload)).toEqual(['token']);
    expect(JSON.stringify(payload)).not.toMatch(/evil|http/);
  });

  it('tokens are stored only as SHA-256 hashes', async () => {
    const { token } = await invited();
    const hash = createHash('sha256').update(token).digest();
    const { rows } = await pools.owner.query<{ raw: number }>(
      `SELECT count(*)::int AS raw FROM app.password_resets WHERE token_hash = convert_to($1, 'UTF8')`,
      [token],
    );
    expect(rows[0]?.raw).toBe(0);
    const stored = await inTenant<{ n: number }>(
      pools,
      tenant,
      'SELECT count(*)::int AS n FROM app.invitations WHERE token_hash = $1',
      [hash],
    );
    expect(stored[0]?.n).toBe(1);
  });
});

describe('C2 and B3: reset requests', () => {
  it('known, unknown and deactivated emails get the same 202 after the same minimum time; only the known one is sent', async () => {
    const known = await newUser(pools);
    const deactivated = await newUser(pools, { status: 'deactivated' });
    const unknown = email();
    const results = [];
    for (const address of [known.email, unknown, deactivated.email]) {
      const started = Date.now();
      const r = await forgot(address);
      results.push({ ...comparable(r), ms: Date.now() - started });
    }
    for (const r of results) {
      expect(r).toMatchObject({ status: 202, body: { requestId: '<id>' } });
      expect(r.ms).toBeGreaterThanOrEqual(FORGOT_MINIMUM_MS - 5);
    }
    expect(results.map((r) => r.body)).toEqual([
      results[0]?.body,
      results[0]?.body,
      results[0]?.body,
    ]);
    const times = results.map((r) => r.ms);
    expect(Math.max(...times) - Math.min(...times)).toBeLessThan(300);
    expect([
      await emailCount(pools, known.email, 'password_reset'),
      await emailCount(pools, unknown, 'password_reset'),
      await emailCount(pools, deactivated.email, 'password_reset'),
    ]).toEqual([1, 0, 0]);
  });

  it('over the per-account limit: the same 202 and nothing sent, for known and unknown emails alike', async () => {
    const known = await newUser(pools);
    const unknown = email();
    for (const address of [known.email, unknown]) {
      const responses = [];
      for (let i = 0; i < 4; i++) responses.push(comparable(await forgot(address)));
      expect(new Set(responses.map((r) => JSON.stringify(r))).size).toBe(1);
      expect(responses[0]?.status).toBe(202);
    }
    expect(await emailCount(pools, known.email, 'password_reset')).toBe(3);
  });

  it('over the per-IP limit: RATE_LIMITED, for known and unknown emails alike', async () => {
    const ip = '10.210.1.1';
    for (let i = 0; i < 10; i++) expect((await forgot(email(), browser(ip))).status).toBe(202);
    const known = await newUser(pools);
    for (const address of [known.email, email()]) {
      const r = await forgot(address, browser(ip));
      expect(r.status).toBe(429);
      expect(r.body.code).toBe('RATE_LIMITED');
    }
    expect(await emailCount(pools, known.email, 'password_reset')).toBe(0);
  });

  it('reset requests never cause a sign-in lock', async () => {
    const user = await newUser(pools);
    await addMember(pools, tenant, user, ['engineer']);
    for (let i = 0; i < 5; i++) await forgot(user.email);
    expect((await browser().signIn(user.email, user.password)).status).toBe(200);
  });
});

describe('C3: each link works once; a new reset cancels the older one', () => {
  it('a new reset request cancels the older link', async () => {
    const user = await newUser(pools);
    await forgot(user.email);
    const first = await resetToken(user.email);
    await forgot(user.email);
    const second = await resetToken(user.email);
    expect(second).not.toBe(first);
    expect((await reset(first, newPassword())).body.code).toBe('LINK_INVALID');
    expect((await reset(second, newPassword())).status).toBe(204);
    expect((await reset(second, newPassword())).body.code).toBe('LINK_INVALID');
  });

  it('two resets with the same link at the same moment: exactly one succeeds', async () => {
    const user = await newUser(pools);
    await forgot(user.email);
    const token = await resetToken(user.email);
    const [a, b] = [newPassword(), newPassword()];
    const results = await Promise.all([reset(token, a), reset(token, b)]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 400]);
    const winner = results[0]?.status === 204 ? a : b;
    expect((await browser().signIn(user.email, winner)).status).toBe(200);
  });

  it('two reset requests at the same moment leave one open link', async () => {
    const user = await newUser(pools);
    await Promise.all([forgot(user.email), forgot(user.email)]);
    const { rows } = await pools.auth.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.password_resets WHERE user_id = $1 AND used_at IS NULL AND cancelled_at IS NULL',
      [user.id],
    );
    expect(rows[0]?.n).toBe(1);
  });
});

describe('C4: a refused new password does not use up the link; the breach check runs outside transactions', () => {
  it('a short or breached password is refused and the same link still works', async () => {
    const user = await newUser(pools);
    await forgot(user.email);
    const token = await resetToken(user.email);
    expect((await reset(token, 'too-short')).body.code).toBe('VALIDATION_FAILED');
    const breached = newPassword();
    api.breach.breached.add(breached);
    let openDuringCheck = -1;
    api.breach.onRequest = async () => {
      const { rows } = await pools.auth.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE usename = current_user AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%'`,
      );
      openDuringCheck = rows[0]?.n ?? -1;
    };
    try {
      const refused = await reset(token, breached);
      expect(refused.body.code).toBe('VALIDATION_FAILED');
      expect(JSON.stringify(refused.body.details)).toMatch(/known data breach/);
      expect(openDuringCheck).toBe(0);
    } finally {
      api.breach.onRequest = async () => undefined;
    }
    expect((await reset(token, newPassword())).status).toBe(204);
  });
});

describe('C5: a completed reset', () => {
  it('ends all sessions, cancels open resets, clears the failure count and does not sign in', async () => {
    const user = await newUser(pools);
    await addMember(pools, tenant, user, ['engineer']);
    const phone = browser();
    await phone.signIn(user.email, user.password);
    for (let i = 0; i < 3; i++) await browser().signIn(user.email, 'wrong-password-1');
    expect((await browser().signIn(user.email, user.password)).status).toBe(429); // locked

    await forgot(user.email);
    const token = await resetToken(user.email);
    const next = newPassword();
    const done = await reset(token, next);
    expect(done.status).toBe(204);
    expect(done.setCookies).toEqual([]); // not signed in
    expect((await phone.call('GET', '/auth/me')).status).toBe(401);
    const { rows } = await pools.auth.query<{ open: number; resets: number }>(
      `SELECT (SELECT count(*)::int FROM app.sessions WHERE user_id = $1 AND revoked_at IS NULL) AS open,
              (SELECT count(*)::int FROM app.password_resets WHERE user_id = $1 AND used_at IS NULL AND cancelled_at IS NULL) AS resets`,
      [user.id],
    );
    expect(rows[0]).toEqual({ open: 0, resets: 0 });
    expect((await browser().signIn(user.email, next)).status).toBe(200); // lock cleared
  });
});

describe('C5 and B5: failed link tokens are counted by IP address', () => {
  it('ten failed tokens across inspect, accept and reset lock the address for links', async () => {
    const ip = '10.210.2.2';
    const bad = () => randomBytes(32).toString('base64url');
    for (let i = 0; i < 4; i++)
      expect((await inspect(bad(), browser(ip))).body.code).toBe('LINK_INVALID');
    for (let i = 0; i < 3; i++)
      expect((await accept(bad(), {}, browser(ip))).body.code).toBe('LINK_INVALID');
    for (let i = 0; i < 3; i++)
      expect((await reset(bad(), newPassword(), browser(ip))).body.code).toBe('LINK_INVALID');
    const { token } = await invited();
    expect((await inspect(token, browser(ip))).status).toBe(429);
    expect((await inspect(token, browser('10.210.2.3'))).status).toBe(200);
  });
});

describe('C6 and B5: accepting an invitation', () => {
  it('inspect says the organisation, the email, whether an account exists and who is signed in', async () => {
    const fresh = await invited();
    expect((await inspect(fresh.token)).body).toEqual({
      tenantName: 'Invite Tenant',
      email: fresh.address,
      account: 'new',
      signedInAs: 'none',
    });
    const existing = await newUser(pools);
    const forExisting = await invited(existing.email);
    const asInvitee = browser();
    await asInvitee.signIn(existing.email, existing.password);
    expect((await inspect(forExisting.token, asInvitee)).body).toMatchObject({
      account: 'existing',
      signedInAs: 'invitee',
    });
    expect((await inspect(forExisting.token, adminBrowser)).body).toMatchObject({
      signedInAs: 'other',
    });
  });

  it('a new person sets a name and password, is not signed in, then signs in', async () => {
    const { token, address, membershipId } = await invited();
    const password = newPassword();
    expect((await accept(token, { password })).body.code).toBe('VALIDATION_FAILED'); // no name
    const done = await accept(token, { name: 'New Person', password });
    expect(done.status).toBe(200);
    expect(done.body).toEqual({ next: 'sign_in' });
    expect(done.setCookies).toEqual([]);
    const b = browser();
    expect((await b.signIn(address, password)).status).toBe(200);
    const me = await b.call('GET', '/auth/me');
    expect(me.body).toMatchObject({
      user: { name: 'New Person', email: address },
      session: { kind: 'tenant' },
    });
    const rows = await inTenant<{ status: string }>(
      pools,
      tenant,
      'SELECT status FROM app.memberships WHERE id = $1',
      [membershipId],
    );
    expect(rows[0]?.status).toBe('active');
    expect((await accept(token, { name: 'Again', password: newPassword() })).body.code).toBe(
      'LINK_INVALID',
    );
  });

  it('an existing user must sign in as the invited email; the link alone never opens the account', async () => {
    const existing = await newUser(pools);
    const { token } = await invited(existing.email);
    const anonymous = await accept(token, { name: 'Intruder', password: newPassword() });
    expect(anonymous.status).toBe(401);
    expect(anonymous.body).toMatchObject({
      code: 'SIGN_IN_REQUIRED',
      details: { email: existing.email },
    });
    expect(anonymous.setCookies).toEqual([]);
    const other = await accept(token, {}, adminBrowser);
    expect(other.status).toBe(409);
    expect(other.body).toMatchObject({
      code: 'INVITATION_FOR_OTHER_ACCOUNT',
      details: { email: existing.email },
    });
    const invitee = browser();
    await invitee.signIn(existing.email, existing.password);
    expect((await accept(token, {}, invitee)).body).toEqual({ next: 'choose_tenant' });
    const me = await invitee.call('GET', '/auth/me');
    expect((me.body['memberships'] as { tenantId: string }[]).map((m) => m.tenantId)).toContain(
      tenant,
    );
  });

  it('someone signed in with another account cannot accept a new person’s invitation either', async () => {
    const { token } = await invited();
    const r = await accept(token, { name: 'X', password: newPassword() }, adminBrowser);
    expect(r.body.code).toBe('INVITATION_FOR_OTHER_ACCOUNT');
  });

  it('creating the user and accepting roll back together when accept_invitation returns no row', async () => {
    const { token, address, membershipId } = await invited();
    // A membership still 'invited' but already holding a user: invitation_details calls it
    // usable, accept_invitation refuses it, so the new user must disappear with the refusal.
    const holder = await newUser(pools);
    const owner = await pools.owner.connect();
    try {
      await owner.query('BEGIN');
      await owner.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
      await owner.query('UPDATE app.memberships SET user_id = $1 WHERE id = $2', [
        holder.id,
        membershipId,
      ]);
      await owner.query('COMMIT');
    } finally {
      owner.release();
    }
    expect((await inspect(token)).status).toBe(200);
    const r = await accept(token, { name: 'Rolled Back', password: newPassword() });
    expect(r.body.code).toBe('LINK_INVALID');
    const { rows } = await pools.auth.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.users WHERE email = $1',
      [address],
    );
    expect(rows[0]?.n).toBe(0);
  });

  it('two acceptances at the same moment: one account, one success', async () => {
    const { token, address } = await invited();
    const results = await Promise.all([
      accept(token, { name: 'First', password: newPassword() }),
      accept(token, { name: 'Second', password: newPassword() }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
    const { rows } = await pools.auth.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.users WHERE email = $1',
      [address],
    );
    expect(rows[0]?.n).toBe(1);
  });

  it('B6: usable is checked again in the accepting transaction (expired link, suspended tenant)', async () => {
    const { token, membershipId } = await invited();
    const owner = await pools.owner.connect();
    try {
      await owner.query('BEGIN');
      await owner.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
      await owner.query(
        `UPDATE app.invitations SET expires_at = now() - interval '1 second' WHERE membership_id = $1`,
        [membershipId],
      );
      await owner.query('COMMIT');
    } finally {
      owner.release();
    }
    expect((await accept(token, { name: 'Late', password: newPassword() })).body.code).toBe(
      'LINK_INVALID',
    );

    const other = await newTenant(pools, 'Soon Suspended');
    const address = email();
    const otherMembership = await addInvitedMember(pools, other, address, ['engineer']);
    const otherAdmin = await newUser(pools);
    await addMember(pools, other, otherAdmin, ['tenant_admin']);
    const ob = browser();
    await ob.signIn(otherAdmin.email, otherAdmin.password);
    expect((await invite(otherMembership, ob)).status).toBe(202);
    const otherToken = await latestEmailToken(pools, api.keyring, address, 'invitation');
    await pools.platform.query(`UPDATE app.tenants SET status = 'suspended' WHERE id = $1`, [
      other,
    ]);
    expect((await accept(otherToken ?? '', { name: 'X', password: newPassword() })).body.code).toBe(
      'LINK_INVALID',
    );
  });

  it('a TES admin cannot join a tenant through an invitation', async () => {
    const tesAdmin = await newUser(pools);
    await makeTesAdmin(pools, tesAdmin.id);
    const { token, membershipId } = await invited(tesAdmin.email);
    const b = browser();
    await b.signIn(tesAdmin.email, tesAdmin.password);
    expect((await accept(token, {}, b)).body.code).toBe('LINK_INVALID');
    const rows = await inTenant<{ status: string }>(
      pools,
      tenant,
      'SELECT status FROM app.memberships WHERE id = $1',
      [membershipId],
    );
    expect(rows[0]?.status).toBe('invited');
  });
});

describe('C7 and B4: sending and re-sending invitations', () => {
  it('the inviter gets the same 202 whether or not the email has an account', async () => {
    const existing = await newUser(pools);
    const forExisting = await addInvitedMember(pools, tenant, existing.email, ['engineer']);
    const forNew = await addInvitedMember(pools, tenant, email(), ['engineer']);
    const a = comparable(await invite(forExisting));
    const b = comparable(await invite(forNew));
    expect(a).toEqual(b);
    expect(a).toEqual({ status: 202, body: { requestId: '<id>' } });
  });

  it('missing permission, a membership outside the caller’s scope and an active membership keep their normal errors', async () => {
    const engineer = await newUser(pools);
    await addMember(pools, tenant, engineer, ['engineer']);
    const eb = browser();
    await eb.signIn(engineer.email, engineer.password);
    const target = await addInvitedMember(pools, tenant, email(), ['engineer']);
    expect((await invite(target, eb)).body.code).toBe('PERMISSION_DENIED');

    // A distributor admin reaches only its own distributor's memberships.
    const distributor = await newDistributor(pools, tenant);
    const otherDistributor = await newDistributor(pools, tenant);
    const da = await newUser(pools);
    const daMembership = await addInvitedMember(pools, tenant, da.email, ['distributor_admin'], {
      kind: 'distributor',
      distributorId: distributor,
    });
    expect((await invite(daMembership)).status).toBe(202);
    const daToken = await latestEmailToken(pools, api.keyring, da.email, 'invitation');
    const daBrowser = browser();
    await daBrowser.signIn(da.email, da.password);
    expect((await accept(daToken ?? '', {}, daBrowser)).status).toBe(200);
    expect((await daBrowser.signIn(da.email, da.password)).body).toEqual({ next: 'home' });
    const own = await addInvitedMember(pools, tenant, email(), ['distributor_engineer'], {
      kind: 'distributor',
      distributorId: distributor,
    });
    const notOwn = await addInvitedMember(pools, tenant, email(), ['distributor_engineer'], {
      kind: 'distributor',
      distributorId: otherDistributor,
    });
    expect((await invite(own, daBrowser)).status).toBe(202);
    expect((await invite(notOwn, daBrowser)).status).toBe(404);
    expect((await invite(target, daBrowser)).status).toBe(404); // a staff membership
    expect((await invite(randomUUID(), daBrowser)).status).toBe(404);

    // Already active: the admin's own membership.
    const session = (await adminBrowser.call('GET', '/auth/me')).body['session'] as {
      membershipId: string;
    };
    expect((await invite(session.membershipId)).body.code).toBe('CONFLICT');
  });

  it('canAssignRole: an inviter who may not give a membership’s role is refused', async () => {
    const target = await addInvitedMember(pools, tenant, email(), ['engineer']);
    const auth = await api.app.get(AuthService).resolve(adminBrowser.sessionToken ?? '');
    if (auth?.access?.kind !== 'tenant') throw new Error('no tenant session');
    const asDistributorAdmin = {
      ...auth,
      access: { ...auth.access, roles: ['distributor_admin'] },
    };
    await expect(
      api.app.get(InvitationsService).send(asDistributorAdmin, target, 'test'),
    ).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(await openInvitations(target)).toBe(0);
  });

  it('re-sending cancels the old link; two sends at the same moment leave one open link', async () => {
    const { membershipId, token, address } = await invited();
    expect((await invite(membershipId)).status).toBe(202);
    const newer = await latestEmailToken(pools, api.keyring, address, 'invitation');
    expect(newer).not.toBe(token);
    expect((await inspect(token)).body.code).toBe('LINK_INVALID');
    expect((await inspect(newer ?? '')).status).toBe(200);
    const results = await Promise.all([invite(membershipId), invite(membershipId)]);
    expect(results.map((r) => r.status)).toEqual([202, 202]);
    expect(await openInvitations(membershipId)).toBe(1);
  });

  it('links expire after the tenant setting: 7 days by default, changed by the tenant', async () => {
    const expiresInDays = async (membershipId: string) => {
      const rows = await inTenant<{ days: string }>(
        pools,
        tenant,
        `SELECT round(extract(epoch FROM expires_at - now()) / 86400)::text AS days FROM app.invitations
         WHERE membership_id = $1 AND accepted_at IS NULL AND cancelled_at IS NULL`,
        [membershipId],
      );
      return Number(rows[0]?.days);
    };
    const { membershipId } = await invited();
    expect(await expiresInDays(membershipId)).toBe(7);
    await pools.platform.query(
      `INSERT INTO app.tenant_settings (tenant_id, settings) VALUES ($1, '{"invitationLinkDays": 2}')
       ON CONFLICT (tenant_id) DO UPDATE SET settings = '{"invitationLinkDays": 2}'`,
      [tenant],
    );
    try {
      expect((await invite(membershipId)).status).toBe(202);
      expect(await expiresInDays(membershipId)).toBe(2);
    } finally {
      await pools.platform.query(
        `UPDATE app.tenant_settings SET settings = '{}' WHERE tenant_id = $1`,
        [tenant],
      );
    }
  });
});

describe('invitation sends are limited to 5 per membership per hour (counted only when allowed)', () => {
  it('the 6th valid send of one membership is RATE_LIMITED; another membership is not affected', async () => {
    const membershipId = await addInvitedMember(pools, tenant, email(), ['engineer']);
    const statuses = [];
    for (let i = 0; i < 5; i++) statuses.push((await invite(membershipId)).status);
    expect(statuses).toEqual([202, 202, 202, 202, 202]);
    const sixth = await invite(membershipId);
    expect(sixth.status).toBe(429);
    expect(sixth.body.code).toBe('RATE_LIMITED');
    expect(await openInvitations(membershipId)).toBe(1); // the 5th link still works
    const other = await addInvitedMember(pools, tenant, email(), ['engineer']);
    expect((await invite(other)).status).toBe(202);
  });

  it('refused attempts (missing permission, wrong scope) use none of the allowance', async () => {
    const membershipId = await addInvitedMember(pools, tenant, email(), ['engineer']);
    const engineer = await newUser(pools);
    await addMember(pools, tenant, engineer, ['engineer']);
    const eb = browser();
    await eb.signIn(engineer.email, engineer.password);
    const distributor = await newDistributor(pools, tenant);
    const da = await newUser(pools);
    const daMembership = await addInvitedMember(pools, tenant, da.email, ['distributor_admin'], {
      kind: 'distributor',
      distributorId: distributor,
    });
    expect((await invite(daMembership)).status).toBe(202);
    const daBrowser = browser();
    await daBrowser.signIn(da.email, da.password);
    expect(
      (
        await accept(
          (await latestEmailToken(pools, api.keyring, da.email, 'invitation')) ?? '',
          {},
          daBrowser,
        )
      ).status,
    ).toBe(200);
    await daBrowser.signIn(da.email, da.password);
    for (let i = 0; i < 6; i++) {
      expect((await invite(membershipId, eb)).body.code).toBe('PERMISSION_DENIED'); // missing permission
      expect((await invite(membershipId, daBrowser)).status).toBe(404); // outside the distributor's scope
    }
    const valid = [];
    for (let i = 0; i < 6; i++) valid.push((await invite(membershipId)).status);
    expect(valid).toEqual([202, 202, 202, 202, 202, 429]);
  });

  it('an active membership keeps answering CONFLICT, never RATE_LIMITED', async () => {
    const session = (await adminBrowser.call('GET', '/auth/me')).body['session'] as {
      membershipId: string;
    };
    const codes = [];
    for (let i = 0; i < 7; i++) codes.push((await invite(session.membershipId)).body.code);
    expect(codes).toEqual(Array(7).fill('CONFLICT'));
  });
});

describe('B7 and A6: changing the email of an invited membership', () => {
  it('cancels its open invitation; an email already used in the company is refused', async () => {
    const { membershipId, token } = await invited();
    const service = api.app.get(InvitationsService);
    const auth = await api.app.get(AuthService).resolve(adminBrowser.sessionToken ?? '');
    if (!auth) throw new Error('no session');
    const taken = email();
    await addInvitedMember(pools, tenant, taken, ['engineer']);
    await expect(
      service.changeContactEmail(auth, membershipId, ` ${taken.toUpperCase()} `, 'test'),
    ).rejects.toMatchObject({
      code: 'EMAIL_IN_USE_IN_TENANT',
      message: 'This email is already used in your company',
    });
    expect(await openInvitations(membershipId)).toBe(1); // nothing changed
    await service.changeContactEmail(auth, membershipId, email(), 'test');
    expect(await openInvitations(membershipId)).toBe(0);
    expect((await inspect(token)).body.code).toBe('LINK_INVALID');
  });
});

describe('C9: each change, its email and its audit entry commit together; nothing secret is recorded', () => {
  it('a sent invitation has its invitation, email and audit entry; a refused send leaves none', async () => {
    const since = new Date(Date.now() - 1_000);
    const address = email();
    const membershipId = await addInvitedMember(pools, tenant, address, ['engineer']);
    expect((await invite(membershipId)).status).toBe(202);
    const counts = async () =>
      (
        await inTenant<{ invitations: number; audits: number }>(
          pools,
          tenant,
          `SELECT (SELECT count(*)::int FROM app.invitations WHERE membership_id = $1) AS invitations,
                  (SELECT count(*)::int FROM app.audit_log WHERE action = 'invitation.sent' AND entity_id = $1 AND at >= $2) AS audits`,
          [membershipId, since],
        )
      )[0];
    expect(await counts()).toEqual({ invitations: 1, audits: 1 });
    expect(await emailCount(pools, address, 'invitation')).toBe(1);

    const auth = await api.app.get(AuthService).resolve(adminBrowser.sessionToken ?? '');
    if (auth?.access?.kind !== 'tenant') throw new Error('no tenant session');
    const refused = { ...auth, access: { ...auth.access, roles: ['distributor_admin'] } };
    await expect(
      api.app.get(InvitationsService).send(refused, membershipId, 'test'),
    ).rejects.toMatchObject({
      code: 'PERMISSION_DENIED',
    });
    expect(await counts()).toEqual({ invitations: 1, audits: 1 });
    expect(await emailCount(pools, address, 'invitation')).toBe(1);
  });

  it('no token, password or typed unknown email reaches the logs or the audit', async () => {
    const since = new Date(Date.now() - 1_000);
    const unknownTyped = `typed-${randomUUID()}-secret@example.test`;
    await forgot(unknownTyped);
    const user = await newUser(pools);
    await forgot(user.email);
    const token = await resetToken(user.email);
    const password = newPassword();
    await reset(token, password);
    const fresh = await invited();
    const invitePassword = newPassword();
    await accept(fresh.token, { name: 'Logged Person', password: invitePassword });
    const noTenantAudit = (await auditTextSince(pools, since)).join('\n');
    const tenantAudit = (
      await inTenant<{ t: string }>(
        pools,
        tenant,
        'SELECT row_to_json(a)::text AS t FROM app.audit_log a WHERE at >= $1',
        [since],
      )
    )
      .map((r) => r.t)
      .join('\n');
    expect(api.logs.lines.length).toBeGreaterThan(0);
    const logs = api.logs.lines.join('\n');
    for (const secret of [unknownTyped, token, password, fresh.token, invitePassword]) {
      expect(
        noTenantAudit.includes(secret) || tenantAudit.includes(secret) || logs.includes(secret),
      ).toBe(false);
    }
  });
});

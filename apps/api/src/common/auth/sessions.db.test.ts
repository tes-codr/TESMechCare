import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testPools } from '../db/testing/test-databases.js';
import { SignInLimiter, accountKeyForEmail } from './sign-in-limiter.js';
import {
  type AuthApp,
  Browser,
  type TestUser,
  addMember,
  auditActions,
  inTenant,
  newPassword,
  newTenant,
  newUser,
  startAuthApp,
} from './testing/auth-harness.js';

// M1-6 session rules (BRD 7.3 steps 1-2, BRD 15, D-036, D-038, D-068 7), numbered as in the
// M1-6 instructions.

const pools = testPools();
let api: AuthApp;
let tenant: string;
const browser = () => new Browser(api.base);

beforeAll(async () => {
  api = await startAuthApp();
  tenant = await newTenant(pools, 'Session Tenant');
}, 60_000);

afterAll(async () => {
  await api.close();
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

async function signedIn(roles: string[] = ['engineer']) {
  const user = await newUser(pools);
  const membershipId = await addMember(pools, tenant, user, roles);
  const b = browser();
  expect((await b.signIn(user.email, user.password)).status).toBe(200);
  return { user, membershipId, b };
}

async function sessionOf(userId: string) {
  const { rows } = await pools.auth.query<{
    id: string;
    revoked_reason: string | null;
    last_seen_age: number;
  }>(
    `SELECT id, revoked_reason, extract(epoch FROM now() - last_seen_at)::int AS last_seen_age
     FROM app.sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
    [userId],
  );
  if (!rows[0]) throw new Error('no session');
  return rows[0];
}

const ageSession = (userId: string, set: string) =>
  pools.auth.query(`UPDATE app.sessions SET ${set} WHERE user_id = $1 AND revoked_at IS NULL`, [
    userId,
  ]);

describe('rule 2: re-authentication gives a new token; the old one stops working', () => {
  it('rotates the token and records the re-authentication', async () => {
    const since = new Date(Date.now() - 1_000);
    const { user, b } = await signedIn();
    const before = b.sessionToken;
    expect(
      (await b.call('POST', '/auth/reauthenticate', { password: 'wrong-password-1' })).status,
    ).toBe(401);
    expect(b.sessionToken).toBe(before);
    expect((await b.call('POST', '/auth/reauthenticate', { password: user.password })).status).toBe(
      204,
    );
    expect(b.sessionToken).not.toBe(before);

    const old = new Browser(api.base, b.ip);
    old.cookies.set('__Host-mc_session', before ?? '');
    expect((await old.call('GET', '/auth/me')).status).toBe(401);
    expect((await b.call('GET', '/auth/me')).status).toBe(200);
    const { rows } = await pools.auth.query<{ recent: boolean }>(
      `SELECT reauthenticated_at > now() - interval '1 minute' AS recent FROM app.sessions
       WHERE user_id = $1 AND revoked_at IS NULL`,
      [user.id],
    );
    expect(rows[0]?.recent).toBe(true);
    expect(await auditActions(pools, user.id, since)).toEqual([
      'auth.sign_in',
      'auth.reauthenticate_failed',
      'auth.reauthenticate',
    ]);
  });
});

describe('rule 4: user, membership, tenant and roles are read on every request', () => {
  it('suspending the membership stops the next tenant request', async () => {
    const { membershipId, b } = await signedIn();
    expect((await b.call('GET', '/probe/tenant')).status).toBe(200);
    await inTenant(pools, tenant, `UPDATE app.memberships SET status = 'suspended' WHERE id = $1`, [
      membershipId,
    ]);
    const after = await b.call('GET', '/probe/tenant');
    expect(after.status).toBe(403);
    expect(after.body.code).toBe('TENANT_NOT_CHOSEN');
    expect((await b.call('GET', '/auth/me')).body).toMatchObject({
      session: { kind: 'no_tenant' },
    });
  });

  it('suspending the tenant stops the next request', async () => {
    const own = await newTenant(pools, 'Suspended Later');
    const user = await newUser(pools);
    await addMember(pools, own, user, ['engineer']);
    const b = browser();
    await b.signIn(user.email, user.password);
    expect((await b.call('GET', '/probe/tenant')).status).toBe(200);
    await pools.platform.query(`UPDATE app.tenants SET status = 'suspended' WHERE id = $1`, [own]);
    expect((await b.call('GET', '/probe/tenant')).status).toBe(403);
  });

  it('deactivating the user ends the session at the next request', async () => {
    const { user, b } = await signedIn();
    await pools.auth.query(`UPDATE app.users SET status = 'deactivated' WHERE id = $1`, [user.id]);
    expect((await b.call('GET', '/auth/me')).status).toBe(401);
    expect((await sessionOf(user.id)).revoked_reason).toBe('user_deactivated');
  });

  it('a role change applies to the next request with the same session', async () => {
    const { membershipId, b } = await signedIn(['engineer']);
    expect((await b.call('POST', '/probe/settings', {})).status).toBe(403);
    await inTenant(
      pools,
      tenant,
      `INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role)
       VALUES ($1, $2, 'staff', 'tenant_admin')`,
      [tenant, membershipId],
    );
    expect((await b.call('POST', '/probe/settings', {})).status).toBe(200);
    await inTenant(
      pools,
      tenant,
      `DELETE FROM app.membership_roles WHERE membership_id = $1 AND role = 'tenant_admin'`,
      [membershipId],
    );
    expect((await b.call('POST', '/probe/settings', {})).status).toBe(403);
  });
});

describe('rule 5: the strictest limit from current roles; last_seen_at at most once a minute', () => {
  it('becoming a tenant admin shortens the absolute limit of an existing session to 7 days', async () => {
    const control = await signedIn(['engineer']);
    const promoted = await signedIn(['engineer']);
    for (const { user } of [control, promoted])
      await ageSession(user.id, `created_at = now() - interval '8 days'`);
    await inTenant(
      pools,
      tenant,
      `INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role)
       VALUES ($1, $2, 'staff', 'tenant_admin')`,
      [tenant, promoted.membershipId],
    );
    expect((await control.b.call('GET', '/auth/me')).status).toBe(200); // engineers: 30 days
    expect((await promoted.b.call('GET', '/auth/me')).status).toBe(401);
    expect((await sessionOf(promoted.user.id)).revoked_reason).toBe('absolute_timeout');
  });

  it('the idle limit follows current roles too: 12 hours for admins, 7 days for others', async () => {
    const engineer = await signedIn(['engineer']);
    const admin = await signedIn(['tenant_admin']);
    for (const { user } of [engineer, admin])
      await ageSession(user.id, `last_seen_at = now() - interval '13 hours'`);
    expect((await engineer.b.call('GET', '/auth/me')).status).toBe(200);
    expect((await admin.b.call('GET', '/auth/me')).status).toBe(401);
    expect((await sessionOf(admin.user.id)).revoked_reason).toBe('idle_timeout');
  });

  it('updates last_seen_at only when it is more than a minute old', async () => {
    const { user, b } = await signedIn();
    await ageSession(user.id, `last_seen_at = now() - interval '30 seconds'`);
    await b.call('GET', '/auth/me');
    expect((await sessionOf(user.id)).last_seen_age).toBeGreaterThanOrEqual(29);
    await ageSession(user.id, `last_seen_at = now() - interval '2 minutes'`);
    await b.call('GET', '/auth/me');
    expect((await sessionOf(user.id)).last_seen_age).toBeLessThan(5);
  });
});

describe('rule 6: limits keep working when Redis is down', () => {
  it('the in-memory limiter takes over and still locks', async () => {
    const { Redis } = await import('ioredis');
    const down = new Redis('redis://127.0.0.1:1', {
      enableOfflineQueue: false,
      maxRetriesPerRequest: 0,
      lazyConnect: true,
    });
    down.on('error', () => undefined);
    const limiter = new SignInLimiter(
      down,
      { accountFailures: 3, ipAttempts: 10, windowMinutes: 15, lockMinutes: [1] },
      'mc-down',
    );
    const key = accountKeyForEmail('someone@example.test');
    const results = [];
    for (let i = 0; i < 3; i++) results.push(await limiter.accountFailed(key));
    expect(results.map((r) => r.allowed)).toEqual([true, true, false]);
    expect(results[2]?.lockedNow).toBe(true);
    expect((await limiter.accountLocked(key)).allowed).toBe(false);
    down.disconnect();
  });

  it('sign-in through the API still works, and still locks, without Redis', async () => {
    const withoutRedis = await startAuthApp({ redisUrl: 'redis://127.0.0.1:1' });
    try {
      const user = await newUser(pools);
      await addMember(pools, tenant, user, ['engineer']);
      expect((await new Browser(withoutRedis.base).signIn(user.email, user.password)).status).toBe(
        200,
      );
      for (let i = 0; i < 5; i++)
        await new Browser(withoutRedis.base).signIn(user.email, 'wrong-password-1');
      expect((await new Browser(withoutRedis.base).signIn(user.email, user.password)).status).toBe(
        429,
      );
    } finally {
      await withoutRedis.close();
    }
  });
});

describe('rules 8 and 9: password change', () => {
  async function twoBrowsers(): Promise<{ user: TestUser; one: Browser; two: Browser }> {
    const user = await newUser(pools);
    await addMember(pools, tenant, user, ['engineer']);
    const one = browser();
    const two = browser();
    await one.signIn(user.email, user.password);
    await two.signIn(user.email, user.password);
    return { user, one, two };
  }

  it('rule 9: ends every session, the current one included; the new password works, the old does not', async () => {
    const since = new Date(Date.now() - 1_000);
    const { user, one, two } = await twoBrowsers();
    const next = newPassword();
    const changed = await one.call('POST', '/auth/password/change', {
      currentPassword: user.password,
      newPassword: next,
    });
    expect(changed.status).toBe(204);
    expect(
      changed.setCookies.some((c) => c.startsWith('__Host-mc_session=;') && /Max-Age=0/.test(c)),
    ).toBe(true);
    const leftover = new Browser(api.base, one.ip);
    expect((await two.call('GET', '/auth/me')).status).toBe(401);
    expect((await leftover.call('GET', '/auth/me')).status).toBe(401);
    const { rows } = await pools.auth.query<{ open: number }>(
      `SELECT count(*)::int AS open FROM app.sessions WHERE user_id = $1 AND revoked_at IS NULL`,
      [user.id],
    );
    expect(rows[0]?.open).toBe(0);
    expect((await browser().signIn(user.email, user.password)).status).toBe(401);
    expect((await browser().signIn(user.email, next)).status).toBe(200);
    expect(await auditActions(pools, user.id, since)).toContain('auth.password_change');
  });

  it('needs the current password, and a new one of 12 to 256 characters', async () => {
    const { user, one } = await twoBrowsers();
    expect(
      (
        await one.call('POST', '/auth/password/change', {
          currentPassword: 'wrong-password-1',
          newPassword: newPassword(),
        })
      ).status,
    ).toBe(401);
    const short = await one.call('POST', '/auth/password/change', {
      currentPassword: user.password,
      newPassword: 'too-short',
    });
    expect(short.status).toBe(400);
    expect((await one.call('GET', '/auth/me')).status).toBe(200);
  });

  it('rule 8: refuses a breached password; the check runs with no transaction open', async () => {
    const { user, one } = await twoBrowsers();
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
      const refused = await one.call('POST', '/auth/password/change', {
        currentPassword: user.password,
        newPassword: breached,
      });
      expect(refused.status).toBe(400);
      expect(JSON.stringify(refused.body.details)).toMatch(/known data breach/);
      expect(openDuringCheck).toBe(0);
    } finally {
      api.breach.onRequest = async () => undefined;
    }
  });

  it('rule 8: a slow or failing breach service does not block the change (short timeout)', async () => {
    for (const mode of ['slow', 'down'] as const) {
      const { user, one } = await twoBrowsers();
      api.breach.mode = mode;
      try {
        const started = Date.now();
        const result = await one.call('POST', '/auth/password/change', {
          currentPassword: user.password,
          newPassword: newPassword(),
        });
        expect(result.status).toBe(204);
        expect(Date.now() - started).toBeLessThan(5_000);
      } finally {
        api.breach.mode = 'normal';
      }
    }
    expect(api.logs.lines.some((line) => line.includes('auth.breach_check_unavailable'))).toBe(
      true,
    );
  });
});

describe('session list and signing out another session (M1-6 journey)', () => {
  it('lists the user’s own sessions and ends another one', async () => {
    const since = new Date(Date.now() - 1_000);
    const user = await newUser(pools);
    await addMember(pools, tenant, user, ['engineer']);
    const phone = browser();
    const laptop = browser();
    await phone.signIn(user.email, user.password);
    await laptop.signIn(user.email, user.password);
    const listed = (await laptop.call('GET', '/auth/sessions')).body as unknown as {
      id: string;
      current: boolean;
      ip: string;
    }[];
    expect(listed).toHaveLength(2);
    expect(listed.filter((s) => s.current)).toHaveLength(1);
    expect(listed.map((s) => s.ip).sort()).toEqual([laptop.ip, phone.ip].sort());

    const other = listed.find((s) => !s.current);
    expect((await laptop.call('DELETE', `/auth/sessions/${other?.id}`)).status).toBe(204);
    expect((await phone.call('GET', '/auth/me')).status).toBe(401);
    expect((await laptop.call('GET', '/auth/me')).status).toBe(200);
    expect(await auditActions(pools, user.id, since)).toContain('auth.session_revoke');

    // Someone else's session cannot be ended.
    const stranger = await newUser(pools);
    await addMember(pools, tenant, stranger, ['engineer']);
    const strangerBrowser = browser();
    await strangerBrowser.signIn(stranger.email, stranger.password);
    const theirs = (await strangerBrowser.call('GET', '/auth/sessions')).body as unknown as {
      id: string;
    }[];
    expect((await laptop.call('DELETE', `/auth/sessions/${theirs[0]?.id}`)).status).toBe(404);
    expect((await strangerBrowser.call('GET', '/auth/me')).status).toBe(200);
  });
});

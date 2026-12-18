import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PLATFORM_PERMISSIONS } from '../access/permissions.js';
import { testPools } from '../db/testing/test-databases.js';
import { platformSettingsSchema } from '../settings/schemas.js';
import {
  type AuthApp,
  Browser,
  ORIGIN,
  addMember,
  auditActions,
  auditTextSince,
  makeTesAdmin,
  newTenant,
  newUser,
  startAuthApp,
  useSignInLimits,
} from './testing/auth-harness.js';

// M1-6 sign-in rules (BRD 7.3 steps 1-2, BRD 15, D-036 to D-038, D-048, D-068). Each describe
// names the rule it proves, numbered as in the M1-6 instructions.

const pools = testPools();
let api: AuthApp;
let restoreLimits: () => Promise<void>;
let tenantA: string;
let tenantB: string;
const browser = () => new Browser(api.base);

beforeAll(async () => {
  // Small limits so the tests reach them quickly; restored afterwards.
  restoreLimits = await useSignInLimits(pools, {
    accountFailures: 3,
    ipFailures: 10,
    windowMinutes: 15,
    lockMinutes: [1, 2, 15],
  });
  api = await startAuthApp();
  tenantA = await newTenant(pools, 'Rule Tenant A');
  tenantB = await newTenant(pools, 'Rule Tenant B');
}, 60_000);

afterAll(async () => {
  await api.close();
  await restoreLimits();
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

const withoutRequestId = (body: Record<string, unknown>) => ({ ...body, requestId: '<id>' });

describe('rule 1: one response for every failed sign-in, each after one Argon2 check', () => {
  it('unknown email, wrong password, deactivated user and user without a password look the same', async () => {
    const known = await newUser(pools);
    await addMember(pools, tenantA, known, ['engineer']);
    const deactivated = await newUser(pools, { status: 'deactivated' });
    const noPassword = await newUser(pools, { password: null });

    const attempts: [string, string][] = [
      ['nobody-here@example.test', 'whatever-password-1'],
      [known.email, 'wrong-password-123'],
      [deactivated.email, deactivated.password], // correct password, deactivated user
      [noPassword.email, 'any-password-1234'],
    ];
    const responses = [];
    for (const [email, password] of attempts) {
      const checksBefore = api.verifier.checks;
      const result = await browser().signIn(email, password);
      expect(api.verifier.checks - checksBefore).toBe(1); // one Argon2 check, dummy or real
      responses.push({
        status: result.status,
        body: withoutRequestId(result.body),
        cookies: result.setCookies,
      });
    }
    expect(responses[0]).toEqual({
      status: 401,
      body: {
        code: 'INVALID_CREDENTIALS',
        message: 'The email address or password is not correct',
        details: null,
        requestId: '<id>',
      },
      cookies: [],
    });
    for (const response of responses.slice(1)) expect(response).toEqual(responses[0]);
  });

  it('Argon2 checks run through a gate that limits how many run at once', () => {
    expect(api.verifier.gate.maxRunning).toBe(4);
    expect(api.verifier.gate.maxWaiting).toBe(100);
  });
});

describe('rule 2: a new token at sign-in; the old one stops working', () => {
  it('signing in again in the same browser ends the earlier session', async () => {
    const user = await newUser(pools);
    await addMember(pools, tenantA, user, ['engineer']);
    const b = browser();
    expect((await b.signIn(user.email, user.password)).status).toBe(200);
    const first = b.sessionToken;
    expect((await b.signIn(user.email, user.password)).status).toBe(200);
    expect(b.sessionToken).not.toBe(first);

    const stale = new Browser(api.base, b.ip);
    stale.cookies.set('__Host-mc_session', first ?? '');
    expect((await stale.call('GET', '/auth/me')).status).toBe(401);
    expect((await b.call('GET', '/auth/me')).status).toBe(200);
  });
});

describe('rule 3: __Host- cookies and the Origin check', () => {
  it('sets the session and device cookies with __Host-, Secure, HttpOnly, SameSite=Lax, Path=/ and no Domain', async () => {
    const user = await newUser(pools);
    await addMember(pools, tenantA, user, ['engineer']);
    const { setCookies } = await browser().signIn(user.email, user.password);
    expect(setCookies.map((c) => c.split('=')[0]).sort()).toEqual([
      '__Host-mc_device',
      '__Host-mc_session',
    ]);
    for (const cookie of setCookies) {
      const attributes = cookie.split(';').map((a) => a.trim().toLowerCase());
      expect(attributes).toEqual(
        expect.arrayContaining(['path=/', 'secure', 'httponly', 'samesite=lax']),
      );
      expect(attributes.some((a) => a.startsWith('domain='))).toBe(false);
    }
  });

  it('refuses sign-in and every other state-changing request without the app’s Origin', async () => {
    const user = await newUser(pools);
    await addMember(pools, tenantA, user, ['engineer']);
    for (const origin of [null, 'https://evil.example.test', 'http://localhost:5174']) {
      const result = await browser().call(
        'POST',
        '/auth/sign-in',
        { email: user.email, password: user.password },
        { origin },
      );
      expect(result.status).toBe(403);
      expect(result.body.code).toBe('ORIGIN_NOT_ALLOWED');
      expect(result.setCookies).toEqual([]);
    }
    const b = browser();
    await b.signIn(user.email, user.password);
    expect(
      (await b.call('POST', '/auth/sign-out', undefined, { origin: 'https://evil.example.test' }))
        .status,
    ).toBe(403);
    expect((await b.call('GET', '/auth/me', undefined, { origin: null })).status).toBe(200); // reads are not refused
    expect((await b.call('POST', '/auth/sign-out', undefined, { origin: ORIGIN })).status).toBe(
      204,
    );
    expect((await b.call('GET', '/auth/me')).status).toBe(401);
  });
});

describe('rule 6: limits per account and per IP address; locks at most 15 minutes', () => {
  it('locks an account after the failures allowed, even for the right password, and for unknown emails too', async () => {
    const user = await newUser(pools);
    await addMember(pools, tenantA, user, ['engineer']);
    const statuses: number[] = [];
    for (let i = 0; i < 3; i++)
      statuses.push((await browser().signIn(user.email, 'wrong-password-1')).status);
    const locked = await browser().signIn(user.email, user.password);
    expect(statuses).toEqual([401, 401, 401]);
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe('RATE_LIMITED');
    const retry = (locked.body.details as { retryAfterSeconds: number }).retryAfterSeconds;
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(15 * 60);

    const unknown = 'no-such-person@example.test';
    for (let i = 0; i < 3; i++) await browser().signIn(unknown, 'whatever-password');
    expect((await browser().signIn(unknown, 'whatever-password')).status).toBe(429);
  });

  it('limits attempts from one address; forwarded addresses count only from the trusted proxy', async () => {
    const user = await newUser(pools);
    const sameIp = browser();
    for (let i = 0; i < 10; i++)
      await sameIp.call('POST', '/auth/sign-in', { email: `x${i}@example.test`, password: 'p' });
    expect((await sameIp.signIn(user.email, user.password)).status).toBe(429);
    expect((await browser().signIn(user.email, user.password)).status).not.toBe(429);

    // Without a trusted proxy, a forged X-Forwarded-For is ignored: all come from 127.0.0.1.
    const direct = await startAuthApp({ trustedProxies: [] });
    try {
      for (let i = 0; i < 10; i++) {
        await new Browser(direct.base).call('POST', '/auth/sign-in', {
          email: `y${i}@example.test`,
          password: 'p',
        });
      }
      expect((await new Browser(direct.base).signIn(user.email, user.password)).status).toBe(429);
    } finally {
      await direct.close();
    }
  });

  it('never sets a lock longer than 15 minutes', () => {
    const parse = (lockMinutes: number[]) =>
      platformSettingsSchema.safeParse({
        signInLimits: { accountFailures: 5, ipFailures: 30, windowMinutes: 15, lockMinutes },
      }).success;
    expect(parse([5, 10, 15])).toBe(true);
    expect(parse([5, 16])).toBe(false);
  });
});

describe('rule 7: no password, token or typed email in logs or audit; locks audited once', () => {
  it('a password typed into the email box appears nowhere', async () => {
    const since = new Date(Date.now() - 1_000);
    const typedInEmailBox = `Secret-${Math.random().toString(36).slice(2)}-pw`;
    const typedPassword = `Typed-${Math.random().toString(36).slice(2)}-pw`;
    const user = await newUser(pools);
    await addMember(pools, tenantA, user, ['engineer']);
    const b = browser();
    await b.signIn(typedInEmailBox, typedPassword);
    await b.signIn(user.email, typedPassword);
    await b.signIn(user.email, user.password);
    const token = b.sessionToken ?? '';
    const audit = (await auditTextSince(pools, since)).join('\n');
    // The collector holds every app's log lines (it is not empty), so this check is real.
    expect(api.logs.lines.length).toBeGreaterThan(0);
    const logs = api.logs.lines.join('\n');
    for (const secret of [typedInEmailBox, typedPassword, user.password, token]) {
      expect(secret.length).toBeGreaterThan(10);
      expect(audit.includes(secret) || logs.includes(secret)).toBe(false);
    }
  });

  it('repeated blocked attempts write one lock entry, not one per attempt', async () => {
    const since = new Date(Date.now() - 1_000);
    const user = await newUser(pools);
    for (let i = 0; i < 3; i++) await browser().signIn(user.email, 'wrong-password-1');
    for (let i = 0; i < 10; i++) await browser().signIn(user.email, 'wrong-password-1');
    const actions = await auditActions(pools, user.id, since);
    expect(actions.filter((a) => a === 'auth.sign_in_failed')).toHaveLength(3);
    expect(actions.filter((a) => a === 'auth.sign_in_locked')).toHaveLength(1);
  });
});

/**
 * What a failing check prints: status, error code and request ID only. Never the body as a
 * whole, a password, a cookie or a token.
 */
function outcome(result: { status: number; body: Record<string, unknown> }): string {
  return `status ${result.status}, code ${String(result.body['code'] ?? '-')}, requestId ${String(result.body['requestId'] ?? '-')}`;
}

describe('rule 10 and D-071: admin sign-in without MFA, by environment (MFA arrives in M6)', () => {
  const cases = [
    { appEnv: 'local', allowAdminWithoutMfa: undefined, admins: 'allowed' },
    { appEnv: 'test', allowAdminWithoutMfa: undefined, admins: 'allowed' },
    { appEnv: 'ci', allowAdminWithoutMfa: undefined, admins: 'allowed' },
    { appEnv: 'staging', allowAdminWithoutMfa: undefined, admins: 'refused' },
    { appEnv: 'staging', allowAdminWithoutMfa: false, admins: 'refused' },
    { appEnv: 'staging', allowAdminWithoutMfa: true, admins: 'allowed' },
    { appEnv: 'production', allowAdminWithoutMfa: undefined, admins: 'refused' },
  ] as const;

  it.each(cases)(
    'APP_ENV=$appEnv, ALLOW_ADMIN_WITHOUT_MFA=$allowAdminWithoutMfa: admins $admins; other users always allowed',
    async ({ appEnv, allowAdminWithoutMfa, admins }) => {
      const tenantAdmin = await newUser(pools);
      await addMember(pools, tenantA, tenantAdmin, ['tenant_admin']);
      const tesAdmin = await newUser(pools);
      await makeTesAdmin(pools, tesAdmin.id);
      const engineer = await newUser(pools);
      await addMember(pools, tenantA, engineer, ['engineer']);
      // A session made where admins are allowed (test), to carry into this environment.
      const inTest = browser();
      const first = await inTest.signIn(tenantAdmin.email, tenantAdmin.password);
      expect(first.status, `sign-in where admins are allowed: ${outcome(first)}`).toBe(200);

      const here = await startAuthApp({
        appEnv,
        ...(allowAdminWithoutMfa !== undefined && { allowAdminWithoutMfa }),
      });
      try {
        for (const admin of [tenantAdmin, tesAdmin]) {
          const result = await new Browser(here.base).signIn(admin.email, admin.password);
          if (admins === 'allowed') {
            expect(result.status, `admin sign-in: ${outcome(result)}`).toBe(200);
          } else {
            expect(result.status, `admin sign-in: ${outcome(result)}`).toBe(403);
            expect(result.body.code, `admin sign-in: ${outcome(result)}`).toBe('MFA_REQUIRED');
            expect(result.setCookies).toEqual([]);
          }
        }
        const engineerSignIn = await new Browser(here.base).signIn(
          engineer.email,
          engineer.password,
        );
        expect(engineerSignIn.status, `engineer sign-in: ${outcome(engineerSignIn)}`).toBe(200);
        // An admin session made elsewhere works here only where admins are allowed.
        const carried = new Browser(here.base, inTest.ip);
        carried.cookies.set('__Host-mc_session', inTest.sessionToken ?? '');
        const carriedMe = await carried.call('GET', '/auth/me');
        expect(carriedMe.status, `carried session: ${outcome(carriedMe)}`).toBe(
          admins === 'allowed' ? 200 : 401,
        );
      } finally {
        await here.close();
      }
    },
  );

  it('refuses to start where APP_ENV is production with ALLOW_ADMIN_WITHOUT_MFA=true', async () => {
    await expect(
      startAuthApp({ appEnv: 'production', allowAdminWithoutMfa: true }),
    ).rejects.toThrow(/ALLOW_ADMIN_WITHOUT_MFA=true is refused here/);
  });
});

describe('rule 11: one tenant goes straight in, several choose, none is told, TES admin has no tenant', () => {
  it('one tenant: straight in', async () => {
    const user = await newUser(pools);
    await addMember(pools, tenantA, user, ['engineer']);
    const b = browser();
    expect((await b.signIn(user.email, user.password)).body).toEqual({ next: 'home' });
    const me = await b.call('GET', '/auth/me');
    expect(me.body).toMatchObject({
      session: { kind: 'tenant', tenant: { id: tenantA, name: 'Rule Tenant A' } },
    });
    expect((await b.call('GET', '/probe/tenant')).body).toMatchObject({
      kind: 'tenant',
      tenantId: tenantA,
    });
  });

  it('several tenants: chooses, then works in the chosen one; the tenant never comes from input', async () => {
    const user = await newUser(pools);
    const inA = await addMember(pools, tenantA, user, ['engineer']);
    const inB = await addMember(pools, tenantB, user, ['tenant_admin']);
    const b = browser();
    expect((await b.signIn(user.email, user.password)).body).toEqual({ next: 'choose_tenant' });
    expect((await b.call('GET', '/probe/tenant')).body.code).toBe('TENANT_NOT_CHOSEN');
    const me = await b.call('GET', '/auth/me');
    expect(me.body['memberships']).toHaveLength(2);

    expect((await b.call('POST', '/auth/switch-tenant', { membershipId: inA })).status).toBe(204);
    const asA = await b.call('GET', '/probe/tenant', undefined, {
      headers: { 'x-tenant-id': tenantB },
    });
    expect(asA.body).toMatchObject({ tenantId: tenantA, membershipId: inA });
    // As an engineer in A: no settings permission, whatever the body says.
    const refused = await b.call('POST', '/probe/settings', {
      tenantId: tenantB,
      roles: ['tenant_admin'],
    });
    expect(refused.status).toBe(403);
    expect(refused.body.code).toBe('PERMISSION_DENIED');

    expect((await b.call('POST', '/auth/switch-tenant', { membershipId: inB })).status).toBe(204);
    const allowed = await b.call('POST', '/probe/settings', { tenantId: tenantA });
    expect(allowed.status).toBe(200);
    expect(allowed.body).toMatchObject({ access: { tenantId: tenantB, membershipId: inB } });
    // A membership that is not the user's cannot be chosen.
    const stranger = await newUser(pools);
    const strangers = await addMember(pools, tenantA, stranger, ['engineer']);
    expect((await b.call('POST', '/auth/switch-tenant', { membershipId: strangers })).status).toBe(
      404,
    );
  });

  it('no tenant: signed in with a clear state and no tenant access', async () => {
    const user = await newUser(pools);
    const b = browser();
    expect((await b.signIn(user.email, user.password)).body).toEqual({ next: 'no_tenant' });
    expect((await b.call('GET', '/auth/me')).body).toMatchObject({
      session: { kind: 'no_tenant', tenant: null },
      memberships: [],
      permissions: [],
    });
    expect((await b.call('GET', '/probe/tenant')).status).toBe(403);
  });

  it('TES admin: a TES admin session with platform permissions and no tenant', async () => {
    const admin = await newUser(pools);
    await makeTesAdmin(pools, admin.id);
    const b = browser();
    expect((await b.signIn(admin.email, admin.password)).body).toEqual({ next: 'platform' });
    const me = await b.call('GET', '/auth/me');
    expect(me.body).toMatchObject({
      session: { kind: 'platform', tenant: null },
      memberships: [],
      modules: [],
    });
    expect(me.body['permissions']).toEqual([...PLATFORM_PERMISSIONS]);
    expect((await b.call('POST', '/probe/settings', {})).status).toBe(403);
    expect(
      (await b.call('POST', '/auth/switch-tenant', { membershipId: crypto.randomUUID() })).status,
    ).toBe(403);
  });
});

describe('D-068 6-7: /auth/me for menus; several roles add together', () => {
  it('returns the permissions of all the membership’s roles and the tenant’s active modules', async () => {
    const user = await newUser(pools);
    await addMember(pools, tenantA, user, ['engineer', 'service_manager']);
    await pools.platform.query(
      `INSERT INTO app.tenant_modules (tenant_id, module_code, state) VALUES ($1, 'REGISTRY', 'active'), ($1, 'SERVICE', 'active'), ($1, 'AMC', 'inactive')`,
      [tenantA],
    );
    const b = browser();
    await b.signIn(user.email, user.password);
    const me = await b.call('GET', '/auth/me');
    expect(me.body['modules']).toEqual(['REGISTRY', 'SERVICE']);
    expect(me.body['permissions']).toEqual(
      expect.arrayContaining(['tenant.profile.view', 'memberships.view', 'teams.view']),
    );
    expect(me.body['permissions']).not.toContain('tenant.settings.edit');
  });

  it('writes its audit entries: sign-in, switch, sign-out', async () => {
    const since = new Date(Date.now() - 1_000);
    const user = await newUser(pools);
    const inA = await addMember(pools, tenantA, user, ['engineer']);
    await addMember(pools, tenantB, user, ['engineer']);
    const b = browser();
    await b.signIn(user.email, user.password);
    await b.call('POST', '/auth/switch-tenant', { membershipId: inA });
    await b.call('POST', '/auth/sign-out');
    expect(await auditActions(pools, user.id, since)).toEqual([
      'auth.sign_in',
      'auth.switch_tenant',
      'auth.sign_out',
    ]);
  });
});

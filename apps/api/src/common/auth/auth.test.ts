import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { APP_ENVS, adminWithoutMfaAllowed, loadAppConfig } from '../config/app-config.js';
import { clientIp } from './auth.controller.js';
import { checkBreachedPassword } from './breach-check.js';
import { ConcurrencyGate } from './concurrency-gate.js';
import { SESSION_COOKIE, cookieHeader, parseCookies } from './cookies.js';
import { accountKeyForEmail } from './sign-in-limiter.js';
import { TOKEN_FORMAT, hashToken, newToken } from './tokens.js';

// M1-6 building blocks without a database.

describe('rule 1: the Argon2 gate limits checks running at once', () => {
  it('never runs more than its limit, and refuses when the line is full', async () => {
    const gate = new ConcurrencyGate(2, 3);
    let running = 0;
    let peak = 0;
    const release: (() => void)[] = [];
    const work = () =>
      gate.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise<void>((resolve) => release.push(resolve));
        running -= 1;
      });
    const started = Array.from({ length: 5 }, work);
    await new Promise((r) => setTimeout(r, 10));
    expect(peak).toBe(2);
    await expect(work()).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    while (release.length > 0 || running > 0) {
      release.shift()?.();
      await new Promise((r) => setTimeout(r, 1));
    }
    await Promise.all(started);
    expect(peak).toBe(2);
    expect(gate.active).toBe(0);
  });
});

describe('D-071: admin sign-in without MFA, by environment', () => {
  const config = (env: Record<string, string>) =>
    loadAppConfig({ APP_URL: 'http://x.test', ...env });

  it('local, test and ci: allowed, with or without the flag', () => {
    for (const APP_ENV of ['local', 'test', 'ci']) {
      expect(config({ APP_ENV }).allowAdminWithoutMfa).toBe(true);
      expect(config({ APP_ENV, ALLOW_ADMIN_WITHOUT_MFA: 'false' }).allowAdminWithoutMfa).toBe(true);
    }
  });

  it('staging: refused by default and with false; allowed with true, with a start-up warning', () => {
    expect(config({ APP_ENV: 'staging' })).toMatchObject({
      allowAdminWithoutMfa: false,
      warnings: [],
    });
    expect(
      config({ APP_ENV: 'staging', ALLOW_ADMIN_WITHOUT_MFA: 'false' }).allowAdminWithoutMfa,
    ).toBe(false);
    const allowed = config({ APP_ENV: 'staging', ALLOW_ADMIN_WITHOUT_MFA: 'true' });
    expect(allowed.allowAdminWithoutMfa).toBe(true);
    expect(allowed.warnings).toHaveLength(1);
    expect(allowed.warnings[0]).toMatch(/ALLOW_ADMIN_WITHOUT_MFA=true.*Demo data only/);
  });

  it('production, missing or unknown APP_ENV: always refused', () => {
    for (const env of [
      { APP_ENV: 'production' },
      {},
      { APP_ENV: '' },
      { APP_ENV: 'prod' },
      { APP_ENV: 'LOCAL' },
    ]) {
      expect(config(env)).toMatchObject({ appEnv: 'production', allowAdminWithoutMfa: false });
    }
  });

  it('refuses to start with the flag true where APP_ENV is production, missing or unknown', () => {
    for (const env of [{ APP_ENV: 'production' }, {}, { APP_ENV: 'prod' }]) {
      expect(() => config({ ...env, ALLOW_ADMIN_WITHOUT_MFA: 'true' })).toThrow(
        /ALLOW_ADMIN_WITHOUT_MFA=true is refused here/,
      );
    }
  });

  it('refuses to start with a flag that is neither true nor false', () => {
    for (const value of ['yes', '1', 'TRUE', 'True ']) {
      expect(() => config({ APP_ENV: 'staging', ALLOW_ADMIN_WITHOUT_MFA: value })).toThrow(
        /must be true or false/,
      );
    }
  });

  it('adminWithoutMfaAllowed is the one rule', () => {
    expect(
      APP_ENVS.map((e) => [e, adminWithoutMfaAllowed(e, false), adminWithoutMfaAllowed(e, true)]),
    ).toEqual([
      ['local', true, true],
      ['test', true, true],
      ['ci', true, true],
      ['staging', false, true],
      ['production', false, false],
    ]);
  });

  it('reads the app origin and the trusted proxies', () => {
    expect(
      config({
        APP_URL: 'http://localhost:5173/',
        APP_ENV: 'local',
        TRUSTED_PROXIES: '10.0.0.0/8, 127.0.0.1',
      }),
    ).toEqual({
      appEnv: 'local',
      appOrigin: 'http://localhost:5173',
      trustedProxies: ['10.0.0.0/8', '127.0.0.1'],
      allowAdminWithoutMfa: true,
      warnings: [],
    });
    expect(config({}).trustedProxies).toEqual([]);
  });
});

describe('rule 3: cookies and tokens', () => {
  it('builds __Host- cookies with every required attribute', () => {
    expect(cookieHeader(SESSION_COOKIE, 'abc', 60)).toBe(
      '__Host-mc_session=abc; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=60',
    );
  });

  it('reads cookies, keeping the first of duplicates', () => {
    expect(parseCookies('a=1; __Host-mc_session=x; a=2').get('a')).toBe('1');
    expect(parseCookies(undefined).size).toBe(0);
  });

  it('tokens are 256 random bits, stored only as their SHA-256', () => {
    const { token, hash } = newToken();
    expect(TOKEN_FORMAT.test(token)).toBe(true);
    expect(hash.equals(hashToken(token))).toBe(true);
    expect(hash.toString('utf8').includes(token)).toBe(false);
    expect(newToken().token).not.toBe(token);
  });
});

describe('rule 7: account keys never hold the typed text', () => {
  it('is a hash of the normalised email', () => {
    const key = accountKeyForEmail('  Someone@Example.TEST ');
    expect(key).toBe(accountKeyForEmail('someone@example.test'));
    expect(key.toLowerCase().includes('someone')).toBe(false);
  });
});

describe('rule 8: breached-password check', () => {
  const sha1 = (p: string) => createHash('sha1').update(p).digest('hex').toUpperCase();
  const fakeFetch = (body: string, status = 200) =>
    (async (url: string | URL | Request) => {
      requested.push(String(url));
      return new Response(body, { status });
    }) as typeof fetch;
  let requested: string[] = [];

  it('sends only the first 5 characters of the SHA-1 and matches locally', async () => {
    requested = [];
    const password = 'correct horse battery staple';
    const hash = sha1(password);
    const result = await checkBreachedPassword(password, {
      url: 'https://range.example.test/range/',
      fetch: fakeFetch(`${hash.slice(5)}:12\r\nABCDEF:0`),
    });
    expect(result).toBe('breached');
    expect(requested).toEqual([`https://range.example.test/range/${hash.slice(0, 5)}`]);
    expect(requested[0]?.includes(hash.slice(5))).toBe(false);
  });

  it('padding lines with a zero count do not match; errors mean unavailable', async () => {
    const hash = sha1('another password 1');
    expect(
      await checkBreachedPassword('another password 1', {
        url: 'x/',
        fetch: fakeFetch(`${hash.slice(5)}:0`),
      }),
    ).toBe('not_found');
    expect(await checkBreachedPassword('p', { url: 'x/', fetch: fakeFetch('', 503) })).toBe(
      'unavailable',
    );
    const failing = (async () => {
      throw new Error('network down');
    }) as typeof fetch;
    expect(await checkBreachedPassword('p', { url: 'x/', fetch: failing })).toBe('unavailable');
  });
});

describe('client addresses', () => {
  it('stores and counts IPv4 clients plainly, whatever socket they came through', () => {
    expect(clientIp('::ffff:10.1.2.3')).toBe('10.1.2.3');
    expect(clientIp('10.1.2.3')).toBe('10.1.2.3');
    expect(clientIp('2001:db8::1')).toBe('2001:db8::1');
    expect(clientIp(undefined)).toBeNull();
  });
});

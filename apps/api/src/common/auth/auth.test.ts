import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { allowsSignInWithoutMfa, appEnv, loadAppConfig } from '../config/app-config.js';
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

describe('rule 10: environments that allow sign-in without MFA', () => {
  it('only local, test and CI; anything missing or unknown counts as production', () => {
    expect(
      ['local', 'test', 'ci'].map((e) => allowsSignInWithoutMfa(appEnv({ APP_ENV: e }))),
    ).toEqual([true, true, true]);
    for (const value of ['staging', 'production', undefined, '', 'LOCAL', 'dev']) {
      expect(allowsSignInWithoutMfa(appEnv(value === undefined ? {} : { APP_ENV: value }))).toBe(
        false,
      );
    }
  });

  it('reads the app origin and the trusted proxies', () => {
    expect(
      loadAppConfig({
        APP_URL: 'http://localhost:5173/',
        APP_ENV: 'local',
        TRUSTED_PROXIES: '10.0.0.0/8, 127.0.0.1',
      }),
    ).toEqual({
      appEnv: 'local',
      appOrigin: 'http://localhost:5173',
      trustedProxies: ['10.0.0.0/8', '127.0.0.1'],
    });
    expect(loadAppConfig({ APP_URL: 'https://app.example.test' }).trustedProxies).toEqual([]);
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

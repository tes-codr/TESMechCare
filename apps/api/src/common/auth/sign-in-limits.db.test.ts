import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testPools } from '../db/testing/test-databases.js';
import {
  type AuthApp,
  Browser,
  type CallResult,
  type TestUser,
  addMember,
  newTenant,
  newUser,
  startAuthApp,
  useSignInLimits,
} from './testing/auth-harness.js';

// M1-6 Part A (D-070): failure limits per account, per known browser and per IP address, and
// the proofs that a lock never tells anyone whether an account exists or a password was right.
// Small limits here: 3 failures per key, 10 per IP address, first lock 1 minute.

const pools = testPools();
let api: AuthApp;
let restoreLimits: () => Promise<void>;
let tenant: string;

beforeAll(async () => {
  restoreLimits = await useSignInLimits(pools, {
    accountFailures: 3,
    ipFailures: 10,
    windowMinutes: 15,
    lockMinutes: [1, 2, 15],
  });
  api = await startAuthApp();
  tenant = await newTenant(pools, 'Limits Tenant');
}, 60_000);

afterAll(async () => {
  await api.close();
  await restoreLimits();
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

const browser = (ip?: string) => new Browser(api.base, ip);
const WRONG = 'wrong-password-123';

async function member(): Promise<TestUser> {
  const user = await newUser(pools);
  await addMember(pools, tenant, user, ['engineer']);
  return user;
}

/** A browser the user has signed in from before: it keeps its device cookie after signing out. */
async function knownBrowser(user: TestUser, ip?: string): Promise<Browser> {
  const b = browser(ip);
  expect((await b.signIn(user.email, user.password)).status).toBe(200);
  expect((await b.call('POST', '/auth/sign-out')).status).toBe(204);
  expect(b.cookies.has('__Host-mc_device')).toBe(true);
  return b;
}

async function lockAccount(email: string): Promise<CallResult[]> {
  const results: CallResult[] = [];
  for (let i = 0; i < 3; i++) results.push(await browser().signIn(email, WRONG));
  return results;
}

const comparable = (r: CallResult) => ({
  status: r.status,
  code: r.body.code,
  message: r.body['message'],
  cookies: r.setCookies,
});
const retryAfter = (r: CallResult) =>
  (r.body['details'] as { retryAfterSeconds: number } | null)?.retryAfterSeconds ?? -1;

describe('Part A 1: an account lock does not lock the user out of their own browser', () => {
  it('an attacker locks the account from another browser; the real user still signs in from their known browser', async () => {
    const user = await member();
    const home = await knownBrowser(user);
    await lockAccount(user.email);
    expect((await browser().signIn(user.email, user.password)).status).toBe(429); // the attacker
    expect((await home.signIn(user.email, user.password)).status).toBe(200); // the user
  });

  it('unknown browsers, an invalid device cookie and another user’s device cookie all meet the account lock', async () => {
    const user = await member();
    const other = await member();
    const othersBrowser = await knownBrowser(other);
    await lockAccount(user.email);

    const invalid = browser();
    invalid.cookies.set('__Host-mc_device', randomBytes(32).toString('base64url'));
    const borrowed = browser();
    borrowed.cookies.set('__Host-mc_device', othersBrowser.cookies.get('__Host-mc_device') ?? '');
    for (const b of [browser(), invalid, borrowed]) {
      expect((await b.signIn(user.email, user.password)).status).toBe(429);
    }
  });

  it('a known browser has its own counter, with the same limit and lock times', async () => {
    const user = await member();
    const home = await knownBrowser(user);
    const laptop = await knownBrowser(user);

    const homeFailures = [];
    for (let i = 0; i < 3; i++) homeFailures.push((await home.signIn(user.email, WRONG)).status);
    expect(homeFailures).toEqual([401, 401, 401]);
    const homeLocked = await home.signIn(user.email, user.password);
    expect(homeLocked.status).toBe(429);
    // Another known browser and unknown browsers are not affected by the home browser's lock.
    expect((await laptop.signIn(user.email, user.password)).status).toBe(200);
    expect((await browser().signIn(user.email, user.password)).status).toBe(200);

    // Same lock time as an account lock (first lock: 1 minute).
    const other = await member();
    await lockAccount(other.email);
    const accountLocked = await browser().signIn(other.email, other.password);
    expect(retryAfter(homeLocked)).toBeGreaterThan(50);
    expect(retryAfter(homeLocked)).toBeLessThanOrEqual(60);
    expect(Math.abs(retryAfter(homeLocked) - retryAfter(accountLocked))).toBeLessThanOrEqual(2);
  });

  it('the IP limit applies to known browsers too', async () => {
    const user = await member();
    const ip = '10.200.1.1';
    const home = await knownBrowser(user, ip);
    for (let i = 0; i < 10; i++)
      await browser(ip).signIn(`spray-${i}-${Date.now()}@example.test`, WRONG);
    expect((await home.signIn(user.email, user.password)).status).toBe(429);
  });
});

describe('Part A 2: the IP limit counts failures only, IPv6 by /64', () => {
  it('successful sign-ins never count; the 10th failure locks the address', async () => {
    const user = await member();
    const ip = '10.200.2.2';
    for (let i = 0; i < 12; i++) {
      expect((await browser(ip).signIn(user.email, user.password)).status).toBe(200);
    }
    for (let i = 0; i < 9; i++) {
      expect(
        (await browser(ip).signIn(`spray-${i}-${Date.now()}@example.test`, WRONG)).status,
      ).toBe(401);
    }
    expect((await browser(ip).signIn(user.email, WRONG)).status).toBe(401); // the 10th failure
    expect((await browser(ip).signIn(user.email, user.password)).status).toBe(429);
    expect((await browser('10.200.2.3').signIn(user.email, user.password)).status).toBe(200);
  });

  it('IPv6 addresses in one /64 share a counter; another /64 does not', async () => {
    const user = await member();
    const prefix = `2001:db8:${randomBytes(2).toString('hex')}:${randomBytes(2).toString('hex')}`;
    for (let i = 1; i <= 10; i++) {
      await browser(`${prefix}::${i.toString(16)}`).signIn(
        `v6-${i}-${Date.now()}@example.test`,
        WRONG,
      );
    }
    expect(
      (await browser(`${prefix}:aaaa:bbbb:cccc:dddd`).signIn(user.email, user.password)).status,
    ).toBe(429);
    const otherPrefix = `2001:db8:${randomBytes(2).toString('hex')}:ffff`;
    expect((await browser(`${otherPrefix}::1`).signIn(user.email, user.password)).status).toBe(200);
  });
});

describe('Part A 4: proofs', () => {
  it('a. an unknown email locks exactly like a real one, with the same responses', async () => {
    const user = await member();
    const unknown = `nobody-${Date.now()}@example.test`;
    const real = await lockAccount(user.email);
    const fake = await lockAccount(unknown);
    expect(fake.map(comparable)).toEqual(real.map(comparable));
    const realLocked = await browser().signIn(user.email, WRONG);
    const fakeLocked = await browser().signIn(unknown, WRONG);
    expect(comparable(fakeLocked)).toEqual(comparable(realLocked));
    expect(comparable(realLocked)).toMatchObject({ status: 429, code: 'RATE_LIMITED' });
    expect(Math.abs(retryAfter(fakeLocked) - retryAfter(realLocked))).toBeLessThanOrEqual(2);
  });

  it('b. during a lock, a correct password gets the same response as a wrong one', async () => {
    const user = await member();
    await lockAccount(user.email);
    const right = await browser().signIn(user.email, user.password);
    const wrong = await browser().signIn(user.email, WRONG);
    expect(comparable(right)).toEqual(comparable(wrong));
    expect(right.status).toBe(429);
    expect(Math.abs(retryAfter(right) - retryAfter(wrong))).toBeLessThanOrEqual(2);
  });

  it('c. wrong passwords in re-authentication are limited', async () => {
    const user = await member();
    const b = browser();
    await b.signIn(user.email, user.password);
    for (let i = 0; i < 3; i++) {
      expect((await b.call('POST', '/auth/reauthenticate', { password: WRONG })).status).toBe(401);
    }
    const locked = await b.call('POST', '/auth/reauthenticate', { password: user.password });
    expect(locked.status).toBe(429);
    expect(locked.body.code).toBe('RATE_LIMITED');
  });

  it('c. wrong current passwords in password change are limited', async () => {
    const user = await member();
    const b = browser();
    await b.signIn(user.email, user.password);
    const change = (currentPassword: string) =>
      b.call('POST', '/auth/password/change', {
        currentPassword,
        newPassword: `new-${WRONG}-long`,
      });
    for (let i = 0; i < 3; i++) expect((await change(WRONG)).status).toBe(401);
    expect((await change(user.password)).status).toBe(429);
    expect((await b.call('GET', '/auth/me')).status).toBe(200); // nothing changed
  });

  it('d. after rotation (re-authentication, signing in again) the old session token is refused', async () => {
    const user = await member();
    const b = browser();
    await b.signIn(user.email, user.password);
    const first = b.sessionToken ?? '';
    await b.call('POST', '/auth/reauthenticate', { password: user.password });
    const second = b.sessionToken ?? '';
    await b.signIn(user.email, user.password);
    const third = b.sessionToken ?? '';
    expect(new Set([first, second, third]).size).toBe(3);
    for (const old of [first, second]) {
      const stale = browser();
      stale.cookies.set('__Host-mc_session', old);
      expect((await stale.call('GET', '/auth/me')).status).toBe(401);
    }
    expect((await b.call('GET', '/auth/me')).status).toBe(200);
  });
});

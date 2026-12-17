import { createHash } from 'node:crypto';
import type { Redis } from 'ioredis';
import {
  RateLimiterMemory,
  RateLimiterRedis,
  type RateLimiterAbstract,
  RateLimiterRes,
} from 'rate-limiter-flexible';
import type { PlatformSettings } from '../settings/schemas.js';
import { normaliseEmail } from '../email.js';

// Sign-in and re-authentication limits (rule 6, architecture 8.2, D-070). Only failed
// passwords count. Each failure counts twice: against a failure key and against the IP
// address. The failure key is the browser's known device when its device cookie belongs to
// this user (from an earlier successful sign-in), otherwise the account, so someone who only
// knows an email can lock unknown browsers out but never the person's own browser. Redis, with
// an in-memory limiter per process when Redis is down, so limits never switch off. A lock lasts
// lockMinutes[n] for the n-th lock of that key in a day, never more than 15 minutes. Keys are
// hashes or IDs: what someone typed in the email box (sometimes a password) never reaches
// Redis, logs or audit.

export type SignInLimits = PlatformSettings['signInLimits'];

export interface LimitResult {
  allowed: boolean;
  /** True only for the failure that started a lock, so a lock is audited once. */
  lockedNow: boolean;
  retryAfterSeconds: number;
}

/** Failure key for a typed email: a hash, never the text itself. Unknown emails get one too. */
export const accountKeyForEmail = (typed: string): string =>
  `email:${createHash('sha256').update(normaliseEmail(typed), 'utf8').digest('hex')}`;
/** Failure key for a browser that this user has signed in from before. */
export const deviceKey = (deviceId: string): string => `device:${deviceId}`;
/** Failure key for password checks inside a session (re-authentication, password change). */
export const accountKeyForUser = (userId: string): string => `user:${userId}`;

/** IPv4 addresses count one by one; IPv6 addresses by their /64, which one client usually holds. */
export function ipBucket(ip: string): string {
  if (!ip.includes(':')) return ip;
  const address = ip.split('%')[0] ?? ip;
  const halves = address.split('::');
  if (halves.length > 2) return ip;
  const toGroups = (part: string | undefined): string[] => {
    if (!part) return [];
    return part.split(':').flatMap((group) => {
      if (!group.includes('.')) return [group];
      const octets = group.split('.').map(Number);
      if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255))
        return ['x'];
      return [
        ((octets[0] ?? 0) * 256 + (octets[1] ?? 0)).toString(16),
        ((octets[2] ?? 0) * 256 + (octets[3] ?? 0)).toString(16),
      ];
    });
  };
  const head = toGroups(halves[0]);
  const tail = toGroups(halves[1]);
  const groups =
    halves.length === 2
      ? [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail]
      : head;
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return ip;
  return `${groups
    .slice(0, 4)
    .map((g) => parseInt(g, 16).toString(16))
    .join(':')}::/64`;
}

export class SignInLimiter {
  private readonly failures: RateLimiterAbstract;
  private readonly ip: RateLimiterAbstract;
  private readonly locks: RateLimiterAbstract;

  constructor(
    redis: Redis | null,
    readonly limits: SignInLimits,
    prefix = 'mc',
  ) {
    const make = (name: string, points: number, duration: number): RateLimiterAbstract => {
      const options = { keyPrefix: `${prefix}:${name}`, points, duration };
      const memory = new RateLimiterMemory(options);
      if (!redis) return memory;
      return new RateLimiterRedis({
        ...options,
        storeClient: redis,
        rejectIfRedisNotReady: true,
        insuranceLimiter: memory,
      });
    };
    const window = limits.windowMinutes * 60;
    this.failures = make('signin_failures', limits.accountFailures, window);
    this.ip = make('signin_ip_failures', limits.ipFailures, window);
    this.locks = make('signin_locks', 1_000, 24 * 3_600);
  }

  /** Whether an account, device or user key is locked now; counts nothing. */
  locked(key: string): Promise<LimitResult> {
    return this.state(this.failures, key, this.limits.accountFailures);
  }

  /** Counts a failed password for the key; the failure that reaches the limit starts the lock. */
  failed(key: string): Promise<LimitResult> {
    return this.fail(this.failures, key, this.limits.accountFailures);
  }

  async succeeded(key: string): Promise<void> {
    await this.failures.delete(key);
  }

  /** Whether the address (IPv6: its /64) is locked now; counts nothing. */
  ipLocked(ip: string): Promise<LimitResult> {
    return this.state(this.ip, `ip:${ipBucket(ip)}`, this.limits.ipFailures);
  }

  /** Counts a failed password from the address; the failure that reaches the limit locks it. */
  ipFailed(ip: string): Promise<LimitResult> {
    return this.fail(this.ip, `ip:${ipBucket(ip)}`, this.limits.ipFailures);
  }

  private async state(
    limiter: RateLimiterAbstract,
    key: string,
    points: number,
  ): Promise<LimitResult> {
    const state = await limiter.get(key);
    const locked = state !== null && state.consumedPoints > points;
    return {
      allowed: !locked,
      lockedNow: false,
      retryAfterSeconds: locked ? Math.ceil(state.msBeforeNext / 1_000) : 0,
    };
  }

  private async fail(
    limiter: RateLimiterAbstract,
    key: string,
    points: number,
  ): Promise<LimitResult> {
    const result = await limiter.consume(key).catch((rejection: unknown) => {
      if (rejection instanceof RateLimiterRes) return rejection;
      throw rejection;
    });
    if (result.consumedPoints < points)
      return { allowed: true, lockedNow: false, retryAfterSeconds: 0 };
    if (result.consumedPoints > points) {
      return {
        allowed: false,
        lockedNow: false,
        retryAfterSeconds: Math.ceil(result.msBeforeNext / 1_000),
      };
    }
    return this.lock(limiter, key);
  }

  /** A lock whose length grows with the locks already started today, never over 15 minutes. */
  private async lock(limiter: RateLimiterAbstract, key: string): Promise<LimitResult> {
    const count = await this.locks.consume(key).catch((r: unknown) => r as RateLimiterRes);
    const index = Math.min(count.consumedPoints - 1, this.limits.lockMinutes.length - 1);
    const seconds = Math.min(this.limits.lockMinutes[index] ?? 15, 15) * 60;
    await limiter.block(key, seconds);
    return { allowed: false, lockedNow: true, retryAfterSeconds: seconds };
  }
}

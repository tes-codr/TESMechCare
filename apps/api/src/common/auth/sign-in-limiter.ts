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

// Sign-in and re-authentication limits (rule 6, architecture 8.2, trade-off 19). Counted per
// account and per IP address in Redis; if Redis is down, an in-memory limiter in this process
// takes over, so limits never switch off. A lock lasts lockMinutes[n] for the n-th lock of the
// day, never more than 15 minutes, so nobody can lock another person out for long. Account
// keys are hashes: what someone typed in the email box (sometimes a password) never reaches
// Redis, logs or audit.

export type SignInLimits = PlatformSettings['signInLimits'];

export interface LimitResult {
  allowed: boolean;
  /** True only for the attempt that started a lock, so a lock is audited once. */
  lockedNow: boolean;
  retryAfterSeconds: number;
}

/** The account key for a typed email: a hash, never the text itself. */
export const accountKeyForEmail = (typed: string): string =>
  `email:${createHash('sha256').update(normaliseEmail(typed), 'utf8').digest('hex')}`;
export const accountKeyForUser = (userId: string): string => `user:${userId}`;

export class SignInLimiter {
  private readonly account: RateLimiterAbstract;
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
    this.account = make('signin_account', limits.accountFailures, window);
    this.ip = make('signin_ip', limits.ipAttempts, window);
    this.locks = make('signin_locks', 1_000, 24 * 3_600);
  }

  /** Counts one attempt from this address; refused while the address is locked. */
  async attemptFromIp(ip: string): Promise<LimitResult> {
    return this.consume(this.ip, `ip:${ip}`, this.limits.ipAttempts);
  }

  /** Whether the account is locked now; counts nothing. */
  async accountLocked(accountKey: string): Promise<LimitResult> {
    const state = await this.account.get(accountKey);
    const locked = state !== null && state.consumedPoints > this.limits.accountFailures;
    return {
      allowed: !locked,
      lockedNow: false,
      retryAfterSeconds: locked ? Math.ceil(state.msBeforeNext / 1_000) : 0,
    };
  }

  /**
   * Counts a failed password for the account. The failure that reaches the limit starts the
   * lock, so with 5 allowed failures the 6th attempt is refused even with the right password.
   */
  async accountFailed(accountKey: string): Promise<LimitResult> {
    const result = await this.account.consume(accountKey).catch((rejection: unknown) => {
      if (rejection instanceof RateLimiterRes) return rejection;
      throw rejection;
    });
    if (result.consumedPoints < this.limits.accountFailures) {
      return { allowed: true, lockedNow: false, retryAfterSeconds: 0 };
    }
    if (result.consumedPoints > this.limits.accountFailures) {
      return {
        allowed: false,
        lockedNow: false,
        retryAfterSeconds: Math.ceil(result.msBeforeNext / 1_000),
      };
    }
    return this.lock(this.account, accountKey);
  }

  async accountSucceeded(accountKey: string): Promise<void> {
    await this.account.delete(accountKey);
  }

  /** Attempts beyond the limit are refused; the first refused one starts the lock. */
  private async consume(
    limiter: RateLimiterAbstract,
    key: string,
    points: number,
  ): Promise<LimitResult> {
    try {
      await limiter.consume(key);
      return { allowed: true, lockedNow: false, retryAfterSeconds: 0 };
    } catch (rejection) {
      if (!(rejection instanceof RateLimiterRes)) throw rejection;
      if (rejection.consumedPoints !== points + 1) {
        return {
          allowed: false,
          lockedNow: false,
          retryAfterSeconds: Math.ceil(rejection.msBeforeNext / 1_000),
        };
      }
      return this.lock(limiter, key);
    }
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

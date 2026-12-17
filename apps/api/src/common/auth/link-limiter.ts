import type { Redis } from 'ioredis';
import {
  RateLimiterMemory,
  RateLimiterRedis,
  type RateLimiterAbstract,
  RateLimiterRes,
} from 'rate-limiter-flexible';
import type { PlatformSettings } from '../settings/schemas.js';
import { ipBucket } from './sign-in-limiter.js';

// Limits for links (D-072): password-reset requests per account and per IP address per hour,
// and failed link tokens (inspect, accept, reset) per IP address per hour. Separate counters
// from sign-in, so a reset request never causes a sign-in lock. Redis with an in-memory
// fallback, as for sign-in. Account keys are hashes of the typed email (accountKeyForEmail).

export type ResetRequestLimits = PlatformSettings['resetRequestLimits'];

const HOUR = 3_600;

export class LinkLimiter {
  private readonly resetAccount: RateLimiterAbstract;
  private readonly resetIp: RateLimiterAbstract;
  private readonly tokenFailuresIp: RateLimiterAbstract;

  constructor(
    redis: Redis | null,
    readonly limits: ResetRequestLimits,
    prefix = 'mc',
  ) {
    const make = (name: string, points: number): RateLimiterAbstract => {
      const options = { keyPrefix: `${prefix}:${name}`, points, duration: HOUR };
      const memory = new RateLimiterMemory(options);
      if (!redis) return memory;
      return new RateLimiterRedis({
        ...options,
        storeClient: redis,
        rejectIfRedisNotReady: true,
        insuranceLimiter: memory,
      });
    };
    this.resetAccount = make('reset_account', limits.perAccountPerHour);
    this.resetIp = make('reset_ip', limits.perIpPerHour);
    this.tokenFailuresIp = make('link_token_failures_ip', limits.perIpPerHour);
  }

  /** Counts a reset request for the account; false once over the hourly limit. */
  resetRequestForAccount(accountKey: string): Promise<boolean> {
    return this.take(this.resetAccount, accountKey);
  }

  /** Counts a reset request from the address (IPv6: its /64); false once over the limit. */
  resetRequestFromIp(ip: string): Promise<boolean> {
    return this.take(this.resetIp, `ip:${ipBucket(ip)}`);
  }

  /** Whether the address has used up its failed-token allowance; counts nothing. */
  async tokenFailuresExceeded(ip: string): Promise<boolean> {
    const state = await this.tokenFailuresIp.get(`ip:${ipBucket(ip)}`);
    return state !== null && state.consumedPoints >= this.limits.perIpPerHour;
  }

  async tokenFailed(ip: string): Promise<void> {
    await this.take(this.tokenFailuresIp, `ip:${ipBucket(ip)}`);
  }

  private async take(limiter: RateLimiterAbstract, key: string): Promise<boolean> {
    try {
      await limiter.consume(key);
      return true;
    } catch (rejection) {
      if (rejection instanceof RateLimiterRes) return false;
      throw rejection;
    }
  }
}

/** Invitation sends (first send, re-send, corrected email) per membership per hour (D-072). */
export const INVITATION_SENDS_PER_HOUR = 5;

/**
 * Limits how often one membership's invitation is sent, so a mistake or a script cannot flood
 * a person's inbox. Same Redis-with-memory-fallback limiter as the link limits.
 */
export class InvitationSendLimiter {
  private readonly sends: RateLimiterAbstract;

  constructor(redis: Redis | null, prefix = 'mc') {
    const options = {
      keyPrefix: `${prefix}:invitation_sends`,
      points: INVITATION_SENDS_PER_HOUR,
      duration: HOUR,
    };
    const memory = new RateLimiterMemory(options);
    this.sends = redis
      ? new RateLimiterRedis({
          ...options,
          storeClient: redis,
          rejectIfRedisNotReady: true,
          insuranceLimiter: memory,
        })
      : memory;
  }

  /** Counts a send for the membership; false once over the hourly limit. */
  async take(membershipId: string): Promise<boolean> {
    try {
      await this.sends.consume(`membership:${membershipId}`);
      return true;
    } catch (rejection) {
      if (rejection instanceof RateLimiterRes) return false;
      throw rejection;
    }
  }
}

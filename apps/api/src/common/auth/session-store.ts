import { randomUUID } from 'node:crypto';
import type { DbClient } from '../db/prisma.js';
import { hashToken, newToken } from './tokens.js';

// Sessions and devices, on the mc_auth client (architecture 8.1, D-048). Each statement runs
// on its own: nothing here holds a transaction open. Tokens are stored only as hashes.

export interface SessionRow {
  id: string;
  user_id: string;
  device_id: string;
  active_tenant_id: string | null;
  active_membership_id: string | null;
  idle_limit_seconds: number;
  created_at: Date;
  last_seen_at: Date;
  absolute_expires_at: Date;
  reauthenticated_at: Date | null;
  /** The database's now(), so every time comparison uses one clock. */
  db_now: Date;
}

export interface NewSession {
  userId: string;
  deviceId: string;
  tenantId: string | null;
  membershipId: string | null;
  idleSeconds: number;
  absoluteSeconds: number;
  ip: string | null;
  userAgent: string | null;
}

export type RevokeReason =
  | 'sign_out'
  | 'signed_out_elsewhere'
  | 'replaced_by_sign_in'
  | 'idle_timeout'
  | 'absolute_timeout'
  | 'user_deactivated'
  | 'mfa_required'
  | 'password_change'
  | 'password_reset';

export class SessionStore {
  constructor(private readonly auth: DbClient) {}

  async create(session: NewSession): Promise<{ id: string; token: string }> {
    const id = randomUUID();
    const { token, hash } = newToken();
    await this.auth.$executeRaw`
      INSERT INTO app.sessions (id, token_hash, user_id, device_id, active_tenant_id,
        active_membership_id, idle_limit_seconds, absolute_expires_at, ip, user_agent)
      VALUES (${id}::uuid, ${hash}, ${session.userId}::uuid, ${session.deviceId}::uuid,
        ${session.tenantId}::uuid, ${session.membershipId}::uuid, ${session.idleSeconds}::int,
        now() + make_interval(secs => ${session.absoluteSeconds}::int),
        ${session.ip}::inet, ${session.userAgent})`;
    return { id, token };
  }

  async findByToken(token: string): Promise<SessionRow | undefined> {
    const rows = await this.auth.$queryRaw<SessionRow[]>`
      SELECT id::text AS id, user_id::text AS user_id, device_id::text AS device_id,
             active_tenant_id::text AS active_tenant_id,
             active_membership_id::text AS active_membership_id, idle_limit_seconds,
             created_at, last_seen_at, absolute_expires_at, reauthenticated_at, now() AS db_now
      FROM app.sessions WHERE token_hash = ${hashToken(token)} AND revoked_at IS NULL`;
    return rows[0];
  }

  /** last_seen_at moves at most once a minute (rule 5). */
  async touch(id: string): Promise<void> {
    await this.auth.$executeRaw`
      UPDATE app.sessions SET last_seen_at = now()
      WHERE id = ${id}::uuid AND last_seen_at < now() - interval '1 minute'`;
  }

  /** A new token for the same session; the old one stops working at once (rule 2). */
  async rotate(id: string, reauthenticated: boolean): Promise<string> {
    const { token, hash } = newToken();
    await this.auth.$executeRaw`
      UPDATE app.sessions SET token_hash = ${hash},
        reauthenticated_at = CASE WHEN ${reauthenticated} THEN now() ELSE reauthenticated_at END
      WHERE id = ${id}::uuid AND revoked_at IS NULL`;
    return token;
  }

  async setTenant(id: string, tenantId: string | null, membershipId: string | null): Promise<void> {
    await this.auth.$executeRaw`
      UPDATE app.sessions SET active_tenant_id = ${tenantId}::uuid,
        active_membership_id = ${membershipId}::uuid
      WHERE id = ${id}::uuid AND revoked_at IS NULL`;
  }

  async revoke(id: string, reason: RevokeReason, userId?: string): Promise<number> {
    return this.auth.$executeRaw`
      UPDATE app.sessions SET revoked_at = now(), revoked_reason = ${reason}
      WHERE id = ${id}::uuid AND revoked_at IS NULL
        AND (${userId ?? null}::uuid IS NULL OR user_id = ${userId ?? null}::uuid)`;
  }

  async revokeAllForUser(userId: string, reason: RevokeReason): Promise<number> {
    return this.auth.$executeRaw`
      UPDATE app.sessions SET revoked_at = now(), revoked_reason = ${reason}
      WHERE user_id = ${userId}::uuid AND revoked_at IS NULL`;
  }

  async listActive(userId: string) {
    return this.auth.$queryRaw<
      {
        id: string;
        created_at: Date;
        last_seen_at: Date;
        ip: string | null;
        user_agent: string | null;
      }[]
    >`
      SELECT id::text AS id, created_at, last_seen_at, host(ip) AS ip, user_agent
      FROM app.sessions
      WHERE user_id = ${userId}::uuid AND revoked_at IS NULL AND absolute_expires_at > now()
        AND last_seen_at + make_interval(secs => idle_limit_seconds) > now()
      ORDER BY last_seen_at DESC`;
  }

  /**
   * The device ID if this device cookie belongs to this user. Device rows are made only by a
   * successful sign-in, so a match means this browser has signed in as this user before. Runs
   * the same query whether or not the email belongs to anyone.
   */
  async knownDevice(
    userId: string | null,
    deviceToken: string | undefined,
  ): Promise<string | undefined> {
    if (!deviceToken) return undefined;
    const rows = await this.auth.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM app.user_devices
      WHERE device_token_hash = ${hashToken(deviceToken)} AND user_id = ${userId}::uuid`;
    return rows[0]?.id;
  }

  /** The device for this browser: the one its cookie names if it is this user's, else a new one. */
  async deviceFor(
    userId: string,
    deviceToken: string | undefined,
  ): Promise<{ id: string; newToken?: string }> {
    if (deviceToken) {
      const rows = await this.auth.$queryRaw<{ id: string }[]>`
        UPDATE app.user_devices SET last_seen_at = now()
        WHERE device_token_hash = ${hashToken(deviceToken)} AND user_id = ${userId}::uuid
        RETURNING id::text AS id`;
      if (rows[0]) return { id: rows[0].id };
    }
    const id = randomUUID();
    const { token, hash } = newToken();
    await this.auth.$executeRaw`
      INSERT INTO app.user_devices (id, user_id, device_token_hash)
      VALUES (${id}::uuid, ${userId}::uuid, ${hash})`;
    return { id, newToken: token };
  }
}

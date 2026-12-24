import { Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { permissionsOf, platformPermissionsOf } from '../access/permissions.js';
import type { RequestAccess } from '../access/require-permission.js';
import type { AuditService } from '../audit/audit.service.js';
import type { AppConfig } from '../config/app-config.js';
import type { DbClient } from '../db/prisma.js';
import type { ObjectStorage } from '../storage/object-storage.js';
import { withTenant } from '../db/transactions.js';
import { normaliseEmail } from '../email.js';
import { AppError } from '../errors/app-error.js';
import { platformSettingsSchema } from '@machinecare/shared';
import type { AuthEmailKeyring } from '../auth-email/keyring.js';
import { checkBreachedPassword } from './breach-check.js';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './passwords.js';
import { PasswordVerifier } from './password-verifier.js';
import { type RevokeReason, SessionStore } from './session-store.js';
import {
  type LimitResult,
  SignInLimiter,
  type SignInLimits,
  accountKeyForEmail,
  accountKeyForUser,
  deviceKey,
} from './sign-in-limiter.js';
import {
  type UserAccess,
  loadUserAccess,
  needsAdminRules,
  sessionLimitsFor,
  usableMemberships,
} from './user-access.js';

// Sign-in and sessions (M1-6, architecture 4.1 steps 1-2 and 8.1-8.2). Rules, numbered as in
// the M1-6 instructions:
//  1 unknown email, wrong password, deactivated user and no password give one response, each
//    after one Argon2 check (PasswordVerifier), at most a few at a time;
//  2 a new token at sign-in and at re-authentication; the old one stops working;
//  4 user, memberships, tenants and roles are read from the database on every request;
//  5 the session limit is the strictest for the user's current roles; last_seen_at moves at
//    most once a minute;
//  6 limits per account and per IP address (SignInLimiter);
//  7 no password, token or typed email is logged or audited; a lock is audited once;
//  8 network calls (breach check) run outside transactions, with a short timeout;
//  9 a password change ends every session, the current one included;
// 10 people who need MFA may sign in only where the config allows it until M6 (D-071);
// 11 one tenant: straight in; several: choose; none: told so; TES admin: no tenant.

export interface AuthServiceOptions {
  app: DbClient;
  auth: DbClient;
  /** mc_platform: used only by the platform module's TES admin services. */
  platform: DbClient;
  /** The storage service (SeaweedFS through standard S3 calls, M2-5). */
  storage: ObjectStorage;
  config: AppConfig;
  redis: Redis | null;
  pwnedPasswordsUrl: string;
  /** Encrypts sign-in email payloads (D-069). */
  keyring: AuthEmailKeyring;
  /** Adds a queued email to the auth-email queue after its transaction commits. */
  enqueueAuthEmail?: (outboxId: string) => Promise<void>;
  /** Queues an import's dry run for the worker after its batch is committed (M2-10). */
  enqueueImport?: (tenantId: string, batchId: string) => Promise<void>;
  verifier?: PasswordVerifier;
  breachFetch?: typeof fetch;
  breachTimeoutMs?: number;
  /** Redis key prefix for limits; tests use their own. */
  limiterPrefix?: string;
}

export type SignInNext = 'home' | 'choose_tenant' | 'no_tenant' | 'platform';

export interface SignInRequest {
  email: string;
  password: string;
  ip: string | null;
  userAgent: string | null;
  sessionToken: string | undefined;
  deviceToken: string | undefined;
  requestId: string;
}

export interface SignInResult {
  sessionToken: string;
  sessionMaxAgeSeconds: number;
  deviceToken?: string;
  next: SignInNext;
}

/** The signed-in request, built on every request from the database. */
export interface RequestAuth {
  sessionId: string;
  userId: string;
  user: UserAccess;
  reauthenticatedAt: Date | null;
  absoluteExpiresAt: Date;
  /** Absent while a user with several tenants has not chosen one, or has none. */
  access: RequestAccess | undefined;
}

const logger = new Logger('Auth');

export class AuthService {
  readonly verifier: PasswordVerifier;
  private readonly store: SessionStore;
  private readonly limiters = new Map<string, SignInLimiter>();

  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
  ) {
    this.verifier = options.verifier ?? new PasswordVerifier();
    this.store = new SessionStore(options.auth);
  }

  // --- sign-in -------------------------------------------------------------------------

  async signIn(request: SignInRequest): Promise<SignInResult> {
    const limiter = this.limiterFor((await this.platformSettings()).signInLimits);
    const ip = request.ip ?? 'unknown';
    const ipState = await limiter.ipLocked(ip);
    if (!ipState.allowed) throw this.rateLimited(ipState);

    const email = normaliseEmail(request.email);
    const found = await this.options.auth.$queryRaw<
      { id: string; status: string; password_hash: string | null }[]
    >`
      SELECT u.id::text AS id, u.status, i.password_hash
      FROM app.users u
      LEFT JOIN app.user_identities i ON i.user_id = u.id AND i.kind = 'password'
      WHERE u.email = ${email}::app.citext`;
    const user = found[0];
    // A browser this user signed in from before has its own failure count, so an account lock
    // caused by someone else does not keep the user out of their own browser (D-070).
    const knownDevice = await this.store.knownDevice(user?.id ?? null, request.deviceToken);
    const failureKey = knownDevice ? deviceKey(knownDevice) : accountKeyForEmail(request.email);
    const keyState = await limiter.locked(failureKey);
    if (!keyState.allowed) throw this.rateLimited(keyState);

    const passwordMatches = await this.verifier.verify(
      user?.password_hash ?? null,
      request.password,
    );
    if (!user || !passwordMatches || user.status !== 'active') {
      const failure = await limiter.failed(failureKey);
      const ipFailure = await limiter.ipFailed(ip);
      if (user) await this.record(user.id, 'auth.sign_in_failed', undefined, request.requestId);
      if (failure.lockedNow) {
        await this.record(
          user?.id ?? null,
          'auth.sign_in_locked',
          { by: knownDevice ? 'device' : 'account' },
          request.requestId,
        );
      }
      if (ipFailure.lockedNow) {
        await this.record(null, 'auth.sign_in_locked', { by: 'ip_address' }, request.requestId);
      }
      throw new AppError('INVALID_CREDENTIALS', 'The email address or password is not correct');
    }
    await limiter.succeeded(failureKey);

    const access = await loadUserAccess(this.options.auth, this.options.app, user.id);
    if (!access)
      throw new AppError('INVALID_CREDENTIALS', 'The email address or password is not correct');
    if (needsAdminRules(access) && !this.options.config.allowAdminWithoutMfa) {
      await this.record(
        user.id,
        'auth.sign_in_refused',
        { reason: 'mfa_required' },
        request.requestId,
      );
      throw new AppError(
        'MFA_REQUIRED',
        'Two-step sign-in is required for this account and is not available yet',
      );
    }

    // Signing in again in the same browser ends the earlier session (rule 2).
    if (request.sessionToken) {
      const previous = await this.store.findByToken(request.sessionToken);
      if (previous) await this.store.revoke(previous.id, 'replaced_by_sign_in');
    }
    const device = await this.store.deviceFor(user.id, request.deviceToken);
    const usable = usableMemberships(access);
    const chosen = !access.isTesAdmin && usable.length === 1 ? usable[0] : undefined;
    const limits = sessionLimitsFor(access);
    const session = await this.store.create({
      userId: user.id,
      deviceId: device.id,
      tenantId: chosen?.tenantId ?? null,
      membershipId: chosen?.membershipId ?? null,
      idleSeconds: limits.idleSeconds,
      absoluteSeconds: limits.absoluteSeconds,
      ip: request.ip,
      userAgent: request.userAgent?.slice(0, 500) ?? null,
    });
    const next: SignInNext = access.isTesAdmin
      ? 'platform'
      : chosen
        ? 'home'
        : usable.length > 1
          ? 'choose_tenant'
          : 'no_tenant';
    await this.record(user.id, 'auth.sign_in', { next }, request.requestId, session.id);
    return {
      sessionToken: session.token,
      sessionMaxAgeSeconds: limits.absoluteSeconds,
      ...(device.newToken !== undefined && { deviceToken: device.newToken }),
      next,
    };
  }

  // --- every request --------------------------------------------------------------------

  /** Steps 1-2 of the request pipeline. Undefined: no valid session (the caller answers 401). */
  async resolve(token: string): Promise<RequestAuth | undefined> {
    const row = await this.store.findByToken(token);
    if (!row) return undefined;
    const user = await loadUserAccess(this.options.auth, this.options.app, row.user_id);
    const end = async (reason: RevokeReason) => {
      await this.store.revoke(row.id, reason);
      return undefined;
    };
    if (!user?.active) return end('user_deactivated');

    const now = row.db_now.getTime();
    const limits = sessionLimitsFor(user);
    const idleSeconds = Math.min(row.idle_limit_seconds, limits.idleSeconds);
    const absoluteEnd = Math.min(
      row.absolute_expires_at.getTime(),
      row.created_at.getTime() + limits.absoluteSeconds * 1_000,
    );
    if (now - row.last_seen_at.getTime() > idleSeconds * 1_000) return end('idle_timeout');
    if (now >= absoluteEnd) return end('absolute_timeout');
    if (needsAdminRules(user) && !this.options.config.allowAdminWithoutMfa) {
      return end('mfa_required');
    }

    let access: RequestAccess | undefined;
    if (user.isTesAdmin) {
      access = { kind: 'platform', userId: user.userId, activeTesAdmin: true };
    } else if (row.active_membership_id) {
      const membership = usableMemberships(user).find(
        (m) => m.membershipId === row.active_membership_id && m.tenantId === row.active_tenant_id,
      );
      if (membership) {
        access = {
          kind: 'tenant',
          tenantId: membership.tenantId,
          membershipId: membership.membershipId,
          roles: membership.roles,
        };
      } else {
        // Membership, tenant or distributor suspended since: the session loses its tenant at once.
        await this.store.setTenant(row.id, null, null);
      }
    }
    if (now - row.last_seen_at.getTime() >= 60_000) await this.store.touch(row.id);
    return {
      sessionId: row.id,
      userId: row.user_id,
      user,
      reauthenticatedAt: row.reauthenticated_at,
      absoluteExpiresAt: new Date(absoluteEnd),
      access,
    };
  }

  // --- signed-in actions ----------------------------------------------------------------

  async me(auth: RequestAuth) {
    const tenantAccess = auth.access?.kind === 'tenant' ? auth.access : undefined;
    const modules = tenantAccess
      ? await withTenant(this.options.app, tenantAccess.tenantId, (tx) =>
          tx.tenant_modules.findMany({
            where: { state: 'active' },
            select: { module_code: true },
            orderBy: { module_code: 'asc' },
          }),
        )
      : [];
    const usable = auth.user.isTesAdmin ? [] : usableMemberships(auth.user);
    const current = usable.find((m) => m.membershipId === tenantAccess?.membershipId);
    return {
      user: { id: auth.userId, name: auth.user.name, email: auth.user.email },
      session: {
        kind: auth.access?.kind ?? (usable.length === 0 ? 'no_tenant' : 'choose_tenant'),
        tenant: current ? { id: current.tenantId, name: current.tenantName } : null,
        membershipId: current?.membershipId ?? null,
      },
      memberships: usable.map((m) => ({
        membershipId: m.membershipId,
        tenantId: m.tenantId,
        tenantName: m.tenantName,
        kind: m.kind,
        displayName: m.displayName,
        roles: m.roles,
      })),
      // For menus only; every endpoint checks again (D-068 6).
      permissions:
        auth.access?.kind === 'tenant'
          ? permissionsOf(auth.access.roles)
          : auth.access?.kind === 'platform'
            ? platformPermissionsOf(auth.access.activeTesAdmin)
            : [],
      modules: modules.map((m) => m.module_code),
    };
  }

  /**
   * People's names for audit lists (M1-12), so lists show names, not IDs. Only the auth module
   * reads users; it returns names only, never email, status or any secret.
   */
  async displayNames(userIds: readonly string[]): Promise<Map<string, string>> {
    const ids = [...new Set(userIds)];
    if (ids.length === 0) return new Map();
    const rows = await this.options.auth.$queryRaw<{ id: string; name: string }[]>`
      SELECT id::text AS id, name FROM app.users WHERE id = ANY(${ids}::uuid[])`;
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  async switchTenant(auth: RequestAuth, membershipId: string, requestId: string): Promise<void> {
    if (auth.user.isTesAdmin) {
      throw new AppError('PERMISSION_DENIED', 'A TES admin session has no organisation');
    }
    const membership = usableMemberships(auth.user).find((m) => m.membershipId === membershipId);
    if (!membership) throw new AppError('NOT_FOUND', 'Organisation not found');
    await this.store.setTenant(auth.sessionId, membership.tenantId, membership.membershipId);
    await this.record(
      auth.userId,
      'auth.switch_tenant',
      { tenant_id: membership.tenantId },
      requestId,
      auth.sessionId,
    );
  }

  /** Password again (rule 2): a new token for this session, and re-authenticated for a while. */
  async reauthenticate(
    auth: RequestAuth,
    password: string,
    ip: string | null,
    requestId: string,
  ): Promise<string> {
    await this.checkOwnPassword(auth, password, ip, requestId);
    const token = await this.store.rotate(auth.sessionId, true);
    await this.record(auth.userId, 'auth.reauthenticate', undefined, requestId, auth.sessionId);
    return token;
  }

  /** Rule 9: every session ends, this one included; the user signs in again. */
  async changePassword(
    auth: RequestAuth,
    currentPassword: string,
    newPassword: string,
    ip: string | null,
    requestId: string,
  ): Promise<void> {
    const length = [...newPassword].length;
    if (length < PASSWORD_MIN_LENGTH || length > PASSWORD_MAX_LENGTH) {
      throw new AppError('VALIDATION_FAILED', 'The new password is not valid', [
        {
          path: 'newPassword',
          message: `Use ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters`,
        },
      ]);
    }
    await this.checkOwnPassword(auth, currentPassword, ip, requestId);
    // Network call, outside any transaction, with a short timeout (rule 8).
    const breach = await checkBreachedPassword(newPassword, {
      url: this.options.pwnedPasswordsUrl,
      timeoutMs: this.options.breachTimeoutMs ?? 3_000,
      ...(this.options.breachFetch !== undefined && { fetch: this.options.breachFetch }),
    });
    if (breach === 'breached') {
      throw new AppError('VALIDATION_FAILED', 'The new password is not valid', [
        {
          path: 'newPassword',
          message: 'This password has appeared in a known data breach. Choose a different one.',
        },
      ]);
    }
    if (breach === 'unavailable')
      logger.warn({ event: 'auth.breach_check_unavailable', userId: auth.userId });
    const hash = await this.verifier.hash(newPassword);
    await this.options.auth.$transaction(async (tx) => {
      await tx.$executeRaw`
        UPDATE app.user_identities SET password_hash = ${hash}
        WHERE user_id = ${auth.userId}::uuid AND kind = 'password'`;
      await tx.$executeRaw`
        UPDATE app.sessions SET revoked_at = now(), revoked_reason = 'password_change'
        WHERE user_id = ${auth.userId}::uuid AND revoked_at IS NULL`;
      await this.audit.record(
        tx,
        { tenantId: null, userId: auth.userId, kind: 'user', requestId },
        { action: 'auth.password_change', entityType: 'user', entityId: auth.userId },
      );
    });
  }

  async listSessions(auth: RequestAuth) {
    const sessions = await this.store.listActive(auth.userId);
    return sessions.map((s) => ({
      id: s.id,
      createdAt: s.created_at,
      lastSeenAt: s.last_seen_at,
      ip: s.ip,
      userAgent: s.user_agent,
      current: s.id === auth.sessionId,
    }));
  }

  async revokeSession(auth: RequestAuth, sessionId: string, requestId: string): Promise<boolean> {
    const reason: RevokeReason = sessionId === auth.sessionId ? 'sign_out' : 'signed_out_elsewhere';
    const revoked = await this.store.revoke(sessionId, reason, auth.userId);
    if (revoked !== 1) throw new AppError('NOT_FOUND', 'Session not found');
    await this.record(auth.userId, 'auth.session_revoke', { reason }, requestId, sessionId);
    return sessionId === auth.sessionId;
  }

  async signOut(auth: RequestAuth, requestId: string): Promise<void> {
    await this.store.revoke(auth.sessionId, 'sign_out');
    await this.record(auth.userId, 'auth.sign_out', undefined, requestId, auth.sessionId);
  }

  /** After a completed password reset (D-072): the account starts again with no failures. */
  async clearSignInFailures(email: string, userId: string): Promise<void> {
    const limiter = this.limiterFor((await this.platformSettings()).signInLimits);
    await limiter.succeeded(accountKeyForEmail(email));
    await limiter.succeeded(accountKeyForUser(userId));
  }

  // --- helpers --------------------------------------------------------------------------

  /** Re-authentication and password change: limited per user and per IP address like sign-in. */
  private async checkOwnPassword(
    auth: RequestAuth,
    password: string,
    ip: string | null,
    requestId: string,
  ): Promise<void> {
    const limiter = this.limiterFor(auth.user.settings.signInLimits);
    const key = accountKeyForUser(auth.userId);
    const ipState = await limiter.ipLocked(ip ?? 'unknown');
    if (!ipState.allowed) throw this.rateLimited(ipState);
    const locked = await limiter.locked(key);
    if (!locked.allowed) throw this.rateLimited(locked);
    const rows = await this.options.auth.$queryRaw<{ password_hash: string }[]>`
      SELECT password_hash FROM app.user_identities
      WHERE user_id = ${auth.userId}::uuid AND kind = 'password'`;
    if (!(await this.verifier.verify(rows[0]?.password_hash ?? null, password))) {
      const failure = await limiter.failed(key);
      const ipFailure = await limiter.ipFailed(ip ?? 'unknown');
      await this.record(
        auth.userId,
        'auth.reauthenticate_failed',
        undefined,
        requestId,
        auth.sessionId,
      );
      if (failure.lockedNow) {
        await this.record(auth.userId, 'auth.sign_in_locked', { by: 'account' }, requestId);
      }
      if (ipFailure.lockedNow) {
        await this.record(null, 'auth.sign_in_locked', { by: 'ip_address' }, requestId);
      }
      throw new AppError('INVALID_CREDENTIALS', 'The password is not correct');
    }
    await limiter.succeeded(key);
  }

  private async platformSettings() {
    const rows = await this.options.auth.$queryRaw<{ settings: unknown }[]>`
      SELECT settings FROM app.platform_settings WHERE id = 1`;
    return platformSettingsSchema.parse(rows[0]?.settings ?? {});
  }

  private limiterFor(limits: SignInLimits): SignInLimiter {
    const key = JSON.stringify(limits);
    let limiter = this.limiters.get(key);
    if (!limiter) {
      limiter = new SignInLimiter(this.options.redis, limits, this.options.limiterPrefix);
      this.limiters.set(key, limiter);
    }
    return limiter;
  }

  private rateLimited(limit: LimitResult): AppError {
    return new AppError('RATE_LIMITED', 'Too many attempts; try again later', {
      retryAfterSeconds: limit.retryAfterSeconds,
    });
  }

  /** Sign-in audit entries have no tenant (D-049). Never a password, token or typed email. */
  private async record(
    userId: string | null,
    action: string,
    after: Record<string, string> | undefined,
    requestId: string,
    sessionId?: string,
  ): Promise<void> {
    await this.options.auth.$transaction((tx) =>
      this.audit.record(
        tx,
        {
          tenantId: null,
          kind: userId ? 'user' : 'system',
          requestId,
          ...(userId !== null && { userId }),
        },
        {
          action,
          ...(sessionId !== undefined && { entityType: 'session', entityId: sessionId }),
          ...(after !== undefined && { after }),
        },
      ),
    );
  }
}

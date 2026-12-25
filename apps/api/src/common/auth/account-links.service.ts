import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { type AuditActor, AuditService } from '../audit/audit.service.js';
import { queueAuthEmail } from '../auth-email/outbox.js';
import { isUniqueViolation } from '../db/errors.js';
import type { Tx } from '../db/prisma.js';
import { normaliseEmail } from '../email.js';
import { AppError } from '../errors/app-error.js';
import { platformSettingsSchema } from '@machinecare/shared';
import { type AuthService, type AuthServiceOptions } from './auth.service.js';
import { checkBreachedPassword } from './breach-check.js';
import { LinkLimiter } from './link-limiter.js';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH } from './passwords.js';
import { accountKeyForEmail } from './sign-in-limiter.js';
import { TOKEN_FORMAT, hashToken, newToken } from './tokens.js';

// M1-8 (D-072): password reset and accepting an invitation. Rules, as numbered in M1-8:
//  1 tokens are 256-bit, stored as hashes, sent in the link fragment and posted in a body;
//    links come from APP_URL; opening a link changes nothing;
//  2 a reset request gets the same 202 after the same minimum time for a known, unknown or
//    deactivated email; limited per account (over: 202, nothing sent) and per IP (over:
//    RATE_LIMITED); never a sign-in lock;
//  3 each link works once, also for two requests at the same moment (FOR UPDATE); a new
//    reset request cancels the older one;
//  4 a refused new password does not use up the link; the breach check runs outside
//    transactions;
//  5 a completed reset ends all sessions, cancels open resets, clears the sign-in failure
//    count and does not sign the user in;
//  6 accepting: a new person sets a name and password; an existing user must be signed in as
//    the invited email; another signed-in account gets a clear message; creating the user and
//    accepting are one transaction, rolled back if accept_invitation returns no row;
//  9 each change, its email and its audit entry commit together; nothing secret is recorded.
// Failed tokens (inspect, accept, reset) count by IP address.

export const FORGOT_MINIMUM_MS = 600;

const logger = new Logger('AccountLinks');
const invalidLink = () => new AppError('LINK_INVALID', 'This link has expired or was already used');
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export interface InvitationInspection {
  tenantName: string;
  email: string;
  account: 'new' | 'existing';
  signedInAs: 'none' | 'invitee' | 'other';
}

interface Details {
  tenant_name: string;
  email: string;
  usable: boolean;
}

export class AccountLinksService {
  private readonly limiters = new Map<string, LinkLimiter>();

  constructor(
    private readonly options: AuthServiceOptions,
    private readonly authService: AuthService,
    private readonly audit: AuditService,
  ) {}

  // --- password reset -------------------------------------------------------------------

  /** Rule 2: always 202 after at least FORGOT_MINIMUM_MS; the email decides only what is sent. */
  async forgotPassword(typedEmail: string, ip: string | null, requestId: string): Promise<void> {
    const started = Date.now();
    const settings = await this.platformSettings();
    const limiter = this.limiterFor(settings.resetRequestLimits);
    if (!(await limiter.resetRequestFromIp(ip ?? 'unknown'))) {
      throw new AppError('RATE_LIMITED', 'Too many requests; try again later');
    }
    let queued: string | undefined;
    if (await limiter.resetRequestForAccount(accountKeyForEmail(typedEmail))) {
      queued = await this.createReset(
        normaliseEmail(typedEmail),
        settings.passwordResetLinkMinutes,
        requestId,
      );
    }
    if (queued) await this.enqueue(queued);
    await sleep(Math.max(0, FORGOT_MINIMUM_MS - (Date.now() - started)));
  }

  /** Rules 3 to 5. Not signed in afterwards. */
  async resetPassword(
    token: string,
    newPassword: string,
    ip: string | null,
    requestId: string,
  ): Promise<void> {
    const where = ip ?? 'unknown';
    await this.assertTokenAllowance(where);
    const found = TOKEN_FORMAT.test(token)
      ? await this.openReset(this.options.auth, token, false)
      : undefined;
    if (!found) return this.failToken(where);
    this.assertPasswordLength(newPassword, 'newPassword');
    await this.assertNotBreached(newPassword, 'newPassword');
    const hash = await this.authService.verifier.hash(newPassword);

    const reset = await this.options.auth
      .$transaction(async (tx) => {
        const locked = await this.openReset(tx, token, true);
        if (!locked) throw invalidLink();
        const updated = await tx.$executeRaw`
        UPDATE app.user_identities SET password_hash = ${hash}
        WHERE user_id = ${locked.user_id}::uuid AND kind = 'password'`;
        if (updated === 0) {
          await tx.$executeRaw`
          INSERT INTO app.user_identities (id, user_id, kind, password_hash, verified_at)
          VALUES (${randomUUID()}::uuid, ${locked.user_id}::uuid, 'password', ${hash}, now())`;
        }
        await tx.$executeRaw`UPDATE app.password_resets SET used_at = now() WHERE id = ${locked.id}::uuid`;
        // Only one reset can be open (unique index), but cancel defensively.
        await tx.$executeRaw`
        UPDATE app.password_resets SET cancelled_at = now()
        WHERE user_id = ${locked.user_id}::uuid AND id <> ${locked.id}::uuid
          AND used_at IS NULL AND cancelled_at IS NULL`;
        await tx.$executeRaw`
        UPDATE app.sessions SET revoked_at = now(), revoked_reason = 'password_reset'
        WHERE user_id = ${locked.user_id}::uuid AND revoked_at IS NULL`;
        await this.audit.record(
          tx,
          { tenantId: null, userId: locked.user_id, kind: 'user', requestId },
          { action: 'auth.password_reset', entityType: 'user', entityId: locked.user_id },
        );
        return locked;
      })
      .catch((error: unknown) => {
        if (error instanceof AppError && error.code === 'LINK_INVALID') return undefined;
        throw error;
      });
    if (!reset) return this.failToken(where);
    await this.authService.clearSignInFailures(reset.email, reset.user_id);
  }

  // --- invitations ----------------------------------------------------------------------

  /** What the accept page shows. Only someone holding the link (sent to that email) sees it. */
  async inspectInvitation(
    token: string,
    ip: string | null,
    sessionToken: string | undefined,
  ): Promise<InvitationInspection> {
    const where = ip ?? 'unknown';
    await this.assertTokenAllowance(where);
    const details = TOKEN_FORMAT.test(token)
      ? await this.details(this.options.auth, token)
      : undefined;
    if (!details?.usable) return this.failToken(where);
    const existing = await this.userIdForEmail(details.email);
    const session = sessionToken ? await this.authService.resolve(sessionToken) : undefined;
    return {
      tenantName: details.tenant_name,
      email: details.email,
      account: existing ? 'existing' : 'new',
      signedInAs: !session ? 'none' : session.userId === existing ? 'invitee' : 'other',
    };
  }

  /**
   * Rule 6. Returns where the person goes next: 'sign_in' for a new account, 'choose_tenant'
   * for an existing user who has just joined another organisation.
   */
  async acceptInvitation(
    input: { token: string; name?: string | undefined; password?: string | undefined },
    ip: string | null,
    sessionToken: string | undefined,
    requestId: string,
  ): Promise<'sign_in' | 'choose_tenant'> {
    const where = ip ?? 'unknown';
    await this.assertTokenAllowance(where);
    const details = TOKEN_FORMAT.test(input.token)
      ? await this.details(this.options.auth, input.token)
      : undefined;
    if (!details?.usable) return this.failToken(where);
    const existing = await this.userIdForEmail(details.email);
    const session = sessionToken ? await this.authService.resolve(sessionToken) : undefined;

    if (session && session.userId !== existing) {
      throw new AppError(
        'INVITATION_FOR_OTHER_ACCOUNT',
        'This invitation is for a different email address',
        {
          email: details.email,
        },
      );
    }
    if (existing) {
      if (!session) {
        throw new AppError('SIGN_IN_REQUIRED', 'Sign in with the invited email address to accept', {
          email: details.email,
        });
      }
      const accepted = await this.inAcceptTransaction(input.token, async (tx) => {
        await this.acceptOrRollBack(tx, input.token, existing);
      });
      if (!accepted) return this.failToken(where);
      return 'choose_tenant';
    }

    // A new person: name and password first, outside any transaction (rule 4).
    const name = (input.name ?? '').trim();
    if (name.length < 1 || name.length > 200) {
      throw new AppError('VALIDATION_FAILED', 'The request is not valid', [
        { path: 'name', message: 'Enter your name (up to 200 characters)' },
      ]);
    }
    this.assertPasswordLength(input.password ?? '', 'password');
    await this.assertNotBreached(input.password ?? '', 'password');
    const hash = await this.authService.verifier.hash(input.password ?? '');
    const userId = randomUUID();
    const accepted = await this.inAcceptTransaction(input.token, async (tx) => {
      await tx.$executeRaw`
        INSERT INTO app.users (id, email, name)
        VALUES (${userId}::uuid, ${normaliseEmail(details.email)}::app.citext, ${name})`;
      await tx.$executeRaw`
        INSERT INTO app.user_identities (id, user_id, kind, password_hash, verified_at)
        VALUES (${randomUUID()}::uuid, ${userId}::uuid, 'password', ${hash}, now())`;
      await this.acceptOrRollBack(tx, input.token, userId);
      await this.audit.record(
        tx,
        { tenantId: null, userId, kind: 'user', requestId },
        { action: 'auth.account_created', entityType: 'user', entityId: userId },
      );
    });
    if (!accepted) return this.failToken(where);
    return 'sign_in';
  }

  // --- helpers --------------------------------------------------------------------------

  /**
   * One mc_auth transaction that first re-checks invitation_details.usable (D-072 B6), then
   * runs the caller's work. False when the invitation is no longer usable or the work was
   * refused: nothing it wrote stays (a new user and their acceptance roll back together).
   */
  private async inAcceptTransaction(
    token: string,
    work: (tx: Tx) => Promise<void>,
  ): Promise<boolean> {
    try {
      await this.options.auth.$transaction(async (tx) => {
        const details = await this.details(tx, token);
        if (!details?.usable) throw invalidLink();
        await work(tx);
      });
      return true;
    } catch (error) {
      if (error instanceof AppError && error.code === 'LINK_INVALID') return false;
      // Two new-person acceptances at once: the second meets the first one's user.
      if (isUniqueViolation(error, 'users_email_key')) return false;
      throw error;
    }
  }

  private async acceptOrRollBack(tx: Tx, token: string, userId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ membership_id: string }[]>`
      SELECT membership_id::text AS membership_id
      FROM app.accept_invitation(${hashToken(token)}, ${userId}::uuid)`;
    if (rows.length !== 1) throw invalidLink();
  }

  private async createReset(
    email: string,
    minutes: number,
    requestId: string,
  ): Promise<string | undefined> {
    return this.options.auth.$transaction(async (tx) => {
      // Locking the user row queues two requests for the same person (rule 3).
      const users = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM app.users
        WHERE email = ${email}::app.citext AND status = 'active' FOR UPDATE`;
      const user = users[0];
      if (!user) return undefined;
      await tx.$executeRaw`
        UPDATE app.password_resets SET cancelled_at = now()
        WHERE user_id = ${user.id}::uuid AND used_at IS NULL AND cancelled_at IS NULL`;
      const { token, hash } = newToken();
      const expires = await tx.$queryRaw<{ at: Date }[]>`
        SELECT now() + make_interval(mins => ${minutes}::int) AS at`;
      const expiresAt = expires[0]?.at ?? new Date(Date.now() + minutes * 60_000);
      await tx.$executeRaw`
        INSERT INTO app.password_resets (id, user_id, token_hash, expires_at)
        VALUES (${randomUUID()}::uuid, ${user.id}::uuid, ${hash}, ${expiresAt}::timestamptz)`;
      const outboxId = await queueAuthEmail(tx, this.options.keyring, {
        kind: 'password_reset',
        toEmail: email,
        token,
        tokenExpiresAt: expiresAt,
      });
      const actor: AuditActor = { tenantId: null, kind: 'system', requestId };
      await this.audit.record(tx, actor, {
        action: 'auth.password_reset_requested',
        entityType: 'user',
        entityId: user.id,
      });
      return outboxId;
    });
  }

  private async openReset(db: Pick<Tx, '$queryRaw'>, token: string, lock: boolean) {
    const hash = hashToken(token);
    const rows = lock
      ? await db.$queryRaw<{ id: string; user_id: string; email: string }[]>`
          SELECT r.id::text AS id, r.user_id::text AS user_id, u.email::text AS email
          FROM app.password_resets r JOIN app.users u ON u.id = r.user_id
          WHERE r.token_hash = ${hash} AND r.used_at IS NULL AND r.cancelled_at IS NULL
            AND r.expires_at > now() AND u.status = 'active'
          FOR UPDATE OF r`
      : await db.$queryRaw<{ id: string; user_id: string; email: string }[]>`
          SELECT r.id::text AS id, r.user_id::text AS user_id, u.email::text AS email
          FROM app.password_resets r JOIN app.users u ON u.id = r.user_id
          WHERE r.token_hash = ${hash} AND r.used_at IS NULL AND r.cancelled_at IS NULL
            AND r.expires_at > now() AND u.status = 'active'`;
    return rows[0];
  }

  private async details(db: Pick<Tx, '$queryRaw'>, token: string): Promise<Details | undefined> {
    const rows = await db.$queryRaw<Details[]>`
      SELECT tenant_name, email::text AS email, usable FROM app.invitation_details(${hashToken(token)})`;
    return rows[0];
  }

  private async userIdForEmail(email: string): Promise<string | undefined> {
    const rows = await this.options.auth.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM app.users WHERE email = ${normaliseEmail(email)}::app.citext`;
    return rows[0]?.id;
  }

  private assertPasswordLength(password: string, path: string): void {
    const length = [...password].length;
    if (length < PASSWORD_MIN_LENGTH || length > PASSWORD_MAX_LENGTH) {
      throw new AppError('VALIDATION_FAILED', 'The request is not valid', [
        { path, message: `Use ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters` },
      ]);
    }
  }

  /** Outside any transaction, with a short timeout (rule 4). */
  private async assertNotBreached(password: string, path: string): Promise<void> {
    const result = await checkBreachedPassword(password, {
      url: this.options.pwnedPasswordsUrl,
      timeoutMs: this.options.breachTimeoutMs ?? 3_000,
      ...(this.options.breachFetch !== undefined && { fetch: this.options.breachFetch }),
    });
    if (result === 'breached') {
      throw new AppError('VALIDATION_FAILED', 'The request is not valid', [
        {
          path,
          message: 'This password has appeared in a known data breach. Choose a different one.',
        },
      ]);
    }
    if (result === 'unavailable') logger.warn({ event: 'auth.breach_check_unavailable' });
  }

  /**
   * For other token lookups (QR labels, M2-9): RATE_LIMITED once this address has used up its
   * failed-token allowance, the same counter as invitation and reset links.
   */
  checkTokenAllowance(ip: string): Promise<void> {
    return this.assertTokenAllowance(ip);
  }

  /** Counts one failed token from this address (an unknown, revoked or other tenant's label). */
  async recordFailedToken(ip: string): Promise<void> {
    const limits = (await this.platformSettings()).resetRequestLimits;
    await this.limiterFor(limits).tokenFailed(ip);
  }

  private async assertTokenAllowance(ip: string): Promise<void> {
    const limits = (await this.platformSettings()).resetRequestLimits;
    if (await this.limiterFor(limits).tokenFailuresExceeded(ip)) {
      throw new AppError('RATE_LIMITED', 'Too many attempts; try again later');
    }
  }

  private async failToken(ip: string): Promise<never> {
    const limits = (await this.platformSettings()).resetRequestLimits;
    await this.limiterFor(limits).tokenFailed(ip);
    throw invalidLink();
  }

  private async enqueue(outboxId: string): Promise<void> {
    if (!this.options.enqueueAuthEmail) return;
    // After the commit; if this is slow or fails, the sweep sends it within a minute.
    await Promise.race([this.options.enqueueAuthEmail(outboxId), sleep(2_000)]).catch(() =>
      logger.warn({ event: 'auth_email.enqueue_failed', id: outboxId }),
    );
  }

  private async platformSettings() {
    const rows = await this.options.auth.$queryRaw<{ settings: unknown }[]>`
      SELECT settings FROM app.platform_settings WHERE id = 1`;
    return platformSettingsSchema.parse(rows[0]?.settings ?? {});
  }

  private limiterFor(limits: LinkLimiter['limits']): LinkLimiter {
    const key = JSON.stringify(limits);
    let limiter = this.limiters.get(key);
    if (!limiter) {
      limiter = new LinkLimiter(this.options.redis, limits, this.options.limiterPrefix);
      this.limiters.set(key, limiter);
    }
    return limiter;
  }
}

import { randomUUID } from 'node:crypto';
import { Logger } from '@nestjs/common';
import { canAssignRole } from '../../common/access/permissions.js';
import type { AuditService } from '../../common/audit/audit.service.js';
import { queueAuthEmail } from '../../common/auth-email/outbox.js';
import type { AuthServiceOptions, RequestAuth } from '../../common/auth/auth.service.js';
import { InvitationSendLimiter } from '../../common/auth/link-limiter.js';
import { newToken } from '../../common/auth/tokens.js';
import { isUniqueViolation } from '../../common/db/errors.js';
import type { Tx } from '../../common/db/prisma.js';
import { withTenant } from '../../common/db/transactions.js';
import { normaliseEmail } from '../../common/email.js';
import { AppError } from '../../common/errors/app-error.js';
import type { SettingsService } from '../../common/settings/settings.service.js';

// Sending and re-sending invitations (M1-8, D-072 rules 7 and B4), and changing the email of a
// membership (B7). The inviter always gets the same answer and never learns whether the email
// already has an account. Permission (memberships.invite) is checked by the endpoint; here:
// record scope (a distributor admin only within its own distributor), canAssignRole for every
// role on the membership, and the membership must still be invited. Re-sending cancels the old
// link; the membership row is locked, so two sends at the same moment leave one open link.

const logger = new Logger('Invitations');

interface TargetMembership {
  id: string;
  contact_email: string;
  status: string;
  user_id: string | null;
  kind: string;
  distributor_id: string | null;
}

function tenantAccess(auth: RequestAuth) {
  if (auth.access?.kind !== 'tenant')
    throw new AppError('TENANT_NOT_CHOSEN', 'Choose an organisation first');
  return auth.access;
}

export class InvitationsService {
  private readonly sendLimiter: InvitationSendLimiter;

  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {
    this.sendLimiter = new InvitationSendLimiter(options.redis, options.limiterPrefix);
  }

  async send(auth: RequestAuth, membershipId: string, requestId: string): Promise<void> {
    const access = tenantAccess(auth);
    // Checks first (scope, roles, still invited), so a refused attempt uses no allowance; then
    // the send is counted (5 per membership per hour, D-072) before the transaction, which
    // repeats the checks under the row lock.
    await withTenant(this.options.app, access.tenantId, (tx) =>
      this.checkSendable(tx, auth, membershipId, false),
    );
    if (!(await this.sendLimiter.take(`${access.tenantId}:${membershipId}`))) {
      throw new AppError('RATE_LIMITED', 'This invitation was sent too often; try again later');
    }
    const outboxId = await withTenant(this.options.app, access.tenantId, async (tx) => {
      const target = await this.checkSendable(tx, auth, membershipId, true);
      await tx.$executeRaw`
        UPDATE app.invitations SET cancelled_at = now()
        WHERE membership_id = ${target.id}::uuid AND accepted_at IS NULL AND cancelled_at IS NULL`;
      const { invitationLinkDays } = (await this.settings.getTenantSettings(tx, access.tenantId))
        .settings;
      const expires = await tx.$queryRaw<{ at: Date; tenant: string }[]>`
        SELECT now() + make_interval(days => ${invitationLinkDays}::int) AS at,
               (SELECT name FROM app.tenants WHERE id = ${access.tenantId}::uuid) AS tenant`;
      const expiresAt = expires[0]?.at ?? new Date();
      const { token, hash } = newToken();
      await tx.$executeRaw`
        INSERT INTO app.invitations (id, tenant_id, membership_id, email, token_hash, expires_at, created_by)
        VALUES (${randomUUID()}::uuid, ${access.tenantId}::uuid, ${target.id}::uuid,
                ${target.contact_email}::app.citext, ${hash}, ${expiresAt}::timestamptz, ${auth.userId}::uuid)`;
      const id = await queueAuthEmail(tx, this.options.keyring, {
        kind: 'invitation',
        toEmail: target.contact_email,
        token,
        tokenExpiresAt: expiresAt,
        data: { tenantName: expires[0]?.tenant ?? '' },
      });
      await this.audit.record(
        tx,
        { tenantId: access.tenantId, userId: auth.userId, kind: 'user', requestId },
        { action: 'invitation.sent', entityType: 'membership', entityId: target.id },
      );
      return id;
    });
    await this.enqueue(outboxId);
  }

  /**
   * Changes a membership's contact email (used by the memberships screens, M1-11). An invited
   * membership's open invitation is cancelled at once, so the old address cannot accept (B7).
   * An email already used in this tenant gives EMAIL_IN_USE_IN_TENANT (D-072 A6).
   */
  async changeContactEmail(
    auth: RequestAuth,
    membershipId: string,
    newEmail: string,
    requestId: string,
  ): Promise<void> {
    const access = tenantAccess(auth);
    const email = normaliseEmail(newEmail);
    try {
      await withTenant(this.options.app, access.tenantId, async (tx) => {
        const target = await this.lockInScope(tx, auth, membershipId);
        await tx.$executeRaw`
          UPDATE app.memberships SET contact_email = ${email}::app.citext, updated_at = now(),
            version = version + 1
          WHERE id = ${target.id}::uuid`;
        if (target.status === 'invited') {
          await tx.$executeRaw`
            UPDATE app.invitations SET cancelled_at = now()
            WHERE membership_id = ${target.id}::uuid AND accepted_at IS NULL AND cancelled_at IS NULL`;
        }
        await this.audit.record(
          tx,
          { tenantId: access.tenantId, userId: auth.userId, kind: 'user', requestId },
          {
            action: 'membership.contact_email_change',
            entityType: 'membership',
            entityId: target.id,
            before: { contact_email: target.contact_email },
            after: { contact_email: email },
          },
        );
      });
    } catch (error) {
      if (isUniqueViolation(error, 'memberships_one_per_email_per_tenant')) {
        throw new AppError('EMAIL_IN_USE_IN_TENANT', 'This email is already used in your company');
      }
      throw error;
    }
  }

  /** Scope, roles the caller may give, and still invited; with `lock`, the row is locked. */
  private async checkSendable(
    tx: Tx,
    auth: RequestAuth,
    membershipId: string,
    lock: boolean,
  ): Promise<TargetMembership> {
    const access = tenantAccess(auth);
    const target = await this.lockInScope(tx, auth, membershipId, lock);
    const roles = await tx.$queryRaw<{ role: string }[]>`
      SELECT role FROM app.membership_roles WHERE membership_id = ${target.id}::uuid`;
    if (roles.some((r) => !canAssignRole(access.roles, r.role))) {
      throw new AppError('PERMISSION_DENIED', 'Permission denied');
    }
    if (target.status !== 'invited' || target.user_id !== null) {
      throw new AppError('CONFLICT', 'This person has already joined');
    }
    return target;
  }

  /** The membership, locked, if the caller may act on it; otherwise NOT_FOUND (4.2: 404). */
  private async lockInScope(
    tx: Tx,
    auth: RequestAuth,
    membershipId: string,
    lock = true,
  ): Promise<TargetMembership> {
    const access = tenantAccess(auth);
    // With lock, the read itself takes the row lock, so the checks see the locked row.
    const rows = lock
      ? await tx.$queryRaw<TargetMembership[]>`
          SELECT id::text AS id, contact_email::text AS contact_email, status, user_id::text AS user_id,
                 kind, distributor_id::text AS distributor_id
          FROM app.memberships WHERE id = ${membershipId}::uuid FOR UPDATE`
      : await tx.$queryRaw<TargetMembership[]>`
          SELECT id::text AS id, contact_email::text AS contact_email, status, user_id::text AS user_id,
                 kind, distributor_id::text AS distributor_id
          FROM app.memberships WHERE id = ${membershipId}::uuid`;
    const target = rows[0];
    const callers = await tx.$queryRaw<{ kind: string; distributor_id: string | null }[]>`
      SELECT kind, distributor_id::text AS distributor_id
      FROM app.memberships WHERE id = ${access.membershipId}::uuid`;
    const caller = callers[0];
    const outOfScope =
      !target ||
      !caller ||
      (caller.kind === 'distributor' &&
        (target.kind !== 'distributor' || target.distributor_id !== caller.distributor_id));
    if (outOfScope) throw new AppError('NOT_FOUND', 'Membership not found');
    return target;
  }

  private async enqueue(outboxId: string): Promise<void> {
    if (!this.options.enqueueAuthEmail) return;
    await Promise.race([
      this.options.enqueueAuthEmail(outboxId),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]).catch(() => logger.warn({ event: 'auth_email.enqueue_failed', id: outboxId }));
  }
}

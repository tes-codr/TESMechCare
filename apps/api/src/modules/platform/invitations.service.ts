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
import {
  type CallerScope,
  type TargetMembership,
  callerScope,
  rolesOf,
  targetInScope,
  tenantAccess,
} from './membership-scope.js';

// Sending and re-sending invitations (M1-8, D-072 rules 7 and B4), cancelling them (M1-11
// rule 3), and changing the email of a membership (B7). The inviter always gets the same
// answer and never learns whether the email already has an account. Permission
// (memberships.invite) is checked by the endpoint; here: record scope (a distributor admin
// only within its own distributor), canAssignRole for every role on the membership, and the
// membership must still be invited. Re-sending cancels the old link; the membership row is
// locked, so two sends at the same moment leave one open link.

const logger = new Logger('Invitations');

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
      return this.issueInTx(tx, access.tenantId, auth.userId, target, requestId);
    });
    await this.enqueue(outboxId);
  }

  /**
   * In the caller's transaction, with the membership locked: cancels the open link, creates a
   * new invitation, queues its email and audits it. Returns the outbox ID to enqueue after
   * commit. Used by send() and by adding a person (M1-11 rule 1).
   */
  async issueInTx(
    tx: Tx,
    tenantId: string,
    userId: string,
    target: Pick<TargetMembership, 'id' | 'contact_email'>,
    requestId: string,
  ): Promise<string> {
    await tx.$executeRaw`
      UPDATE app.invitations SET cancelled_at = now()
      WHERE membership_id = ${target.id}::uuid AND accepted_at IS NULL AND cancelled_at IS NULL`;
    const { invitationLinkDays } = (await this.settings.getTenantSettings(tx, tenantId)).settings;
    const expires = await tx.$queryRaw<{ at: Date; tenant: string }[]>`
      SELECT now() + make_interval(days => ${invitationLinkDays}::int) AS at,
             (SELECT name FROM app.tenants WHERE id = ${tenantId}::uuid) AS tenant`;
    const expiresAt = expires[0]?.at ?? new Date();
    const { token, hash } = newToken();
    await tx.$executeRaw`
      INSERT INTO app.invitations (id, tenant_id, membership_id, email, token_hash, expires_at, created_by)
      VALUES (${randomUUID()}::uuid, ${tenantId}::uuid, ${target.id}::uuid,
              ${target.contact_email}::app.citext, ${hash}, ${expiresAt}::timestamptz, ${userId}::uuid)`;
    const id = await queueAuthEmail(tx, this.options.keyring, {
      kind: 'invitation',
      toEmail: target.contact_email,
      token,
      tokenExpiresAt: expiresAt,
      data: { tenantName: expires[0]?.tenant ?? '' },
    });
    await this.audit.record(
      tx,
      { tenantId, userId, kind: 'user', requestId },
      { action: 'invitation.sent', entityType: 'membership', entityId: target.id },
    );
    return id;
  }

  /** Rule 3: an invited person's open link is cancelled; the membership stays, to correct or re-send. */
  async cancel(auth: RequestAuth, membershipId: string, requestId: string): Promise<void> {
    const access = tenantAccess(auth);
    await withTenant(this.options.app, access.tenantId, async (tx) => {
      const target = await this.checkSendable(tx, auth, membershipId, true);
      const cancelled = await tx.$executeRaw`
        UPDATE app.invitations SET cancelled_at = now()
        WHERE membership_id = ${target.id}::uuid AND accepted_at IS NULL AND cancelled_at IS NULL`;
      if (cancelled === 0) throw new AppError('CONFLICT', 'There is no open invitation to cancel');
      await this.audit.record(
        tx,
        { tenantId: access.tenantId, userId: auth.userId, kind: 'user', requestId },
        { action: 'invitation.cancelled', entityType: 'membership', entityId: target.id },
      );
    });
  }

  /**
   * Changes a membership's contact email. An invited membership's open invitation is cancelled
   * at once, so the old address cannot accept (B7). An email already used in this tenant gives
   * EMAIL_IN_USE_IN_TENANT (D-072 A6). In the caller's transaction, target already locked.
   */
  async changeContactEmailInTx(
    tx: Tx,
    actor: { tenantId: string; userId: string; requestId: string },
    target: TargetMembership,
    newEmail: string,
  ): Promise<void> {
    const email = normaliseEmail(newEmail);
    if (email === target.contact_email) return;
    try {
      await tx.$executeRaw`SAVEPOINT contact_email`;
      await tx.$executeRaw`
        UPDATE app.memberships SET contact_email = ${email}::app.citext, updated_at = now(),
          version = version + 1
        WHERE id = ${target.id}::uuid`;
      await tx.$executeRaw`RELEASE SAVEPOINT contact_email`;
    } catch (error) {
      if (isUniqueViolation(error, 'memberships_one_per_email_per_tenant')) {
        throw new AppError('EMAIL_IN_USE_IN_TENANT', 'This email is already used in your company');
      }
      throw error;
    }
    if (target.status === 'invited') {
      await tx.$executeRaw`
        UPDATE app.invitations SET cancelled_at = now()
        WHERE membership_id = ${target.id}::uuid AND accepted_at IS NULL AND cancelled_at IS NULL`;
    }
    await this.audit.record(
      tx,
      { tenantId: actor.tenantId, userId: actor.userId, kind: 'user', requestId: actor.requestId },
      {
        action: 'membership.contact_email_change',
        entityType: 'membership',
        entityId: target.id,
        before: { contact_email: target.contact_email },
        after: { contact_email: email },
      },
    );
  }

  /** The same, in its own transaction (M1-8 tests). */
  async changeContactEmail(
    auth: RequestAuth,
    membershipId: string,
    newEmail: string,
    requestId: string,
  ): Promise<void> {
    const access = tenantAccess(auth);
    await withTenant(this.options.app, access.tenantId, async (tx) => {
      const scope = await callerScope(tx, auth);
      const target = await targetInScope(tx, scope, membershipId, true);
      await this.changeContactEmailInTx(
        tx,
        { tenantId: access.tenantId, userId: auth.userId, requestId },
        target,
        newEmail,
      );
    });
  }

  async enqueue(outboxId: string): Promise<void> {
    if (!this.options.enqueueAuthEmail) return;
    await Promise.race([
      this.options.enqueueAuthEmail(outboxId),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]).catch(() => logger.warn({ event: 'auth_email.enqueue_failed', id: outboxId }));
  }

  /** Scope, roles the caller may give, and still invited; with `lock`, the row is locked. */
  private async checkSendable(
    tx: Tx,
    auth: RequestAuth,
    membershipId: string,
    lock: boolean,
  ): Promise<TargetMembership> {
    const scope: CallerScope = await callerScope(tx, auth);
    const target = await targetInScope(tx, scope, membershipId, lock);
    if ((target.kind as string) === 'customer') {
      throw new AppError('CONFLICT', CUSTOMER_SIGN_IN_LATER);
    }
    if ((await rolesOf(tx, target.id)).some((role) => !canAssignRole(scope.roles, role))) {
      throw new AppError('PERMISSION_DENIED', 'Permission denied');
    }
    if (target.status !== 'invited' || target.user_id !== null) {
      throw new AppError('CONFLICT', 'This person has already joined');
    }
    return target;
  }
}

/** M2-11: customer people are registered now; they are invited with the portal (M5). */
export const CUSTOMER_SIGN_IN_LATER = 'Customer sign-in arrives with the customer portal';

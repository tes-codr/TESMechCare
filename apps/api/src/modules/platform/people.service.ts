import {
  ADMIN_ROLE,
  DISTRIBUTOR_ROLES,
  STAFF_ROLES,
  canAssignRole,
  hasPermission,
} from '../../common/access/permissions.js';
import type { AuditService } from '../../common/audit/audit.service.js';
import type { AuthServiceOptions, RequestAuth } from '../../common/auth/auth.service.js';
import { isUniqueViolation } from '../../common/db/errors.js';
import { insertMembership } from '../../common/db/inserts.js';
import type { Tx } from '../../common/db/prisma.js';
import { withTenant } from '../../common/db/transactions.js';
import { normaliseEmail } from '../../common/email.js';
import { AppError } from '../../common/errors/app-error.js';
import type { InvitationsService } from './invitations.service.js';
import {
  type CallerScope,
  type TargetMembership,
  callerScope,
  rolesOf,
  targetInScope,
  tenantAccess,
} from './membership-scope.js';
import type { NewPerson, PeopleQuery, PersonPatch } from '@machinecare/shared';

// People in a tenant (M1-11, FR-PLT-002, BRD 5, D-068, D-072): staff and distributor
// memberships, their roles and status. Rules, numbered as in the M1-11 instructions:
//  1 adding a person is one transaction (membership, roles, invitation, email, audit); the
//    browser sends the new membership's ID, so a double click creates one person;
//  2 the list shows one state per person, with search, filters and paging ("not invited" when
//    a membership has no invitation at all);
//  3 an invited person cannot be suspended (no account yet): cancel, correct or re-send;
//  4 the last active tenant admin cannot be suspended or lose the role; a per-tenant lock
//    makes two admins suspending each other at once leave one active;
//  5 nobody changes their own roles or suspends themselves; "remove" means suspend;
//  6 a distributor admin works only within their own distributor (404 outside), gives only
//    distributor roles, may suspend but not reactivate;
// 10 suspend, reactivate and role changes are audited with before and after; suspend and
//    reactivate need a reason.
// Permissions are checked by the endpoints; scope and the rules above here.

export type PersonState =
  | 'not_invited'
  | 'invitation_sent'
  | 'invitation_expired'
  | 'invitation_cancelled'
  | 'active'
  | 'suspended';

interface PersonRow {
  id: string;
  display_name: string;
  contact_email: string;
  contact_phone: string | null;
  kind: 'staff' | 'distributor';
  distributor_id: string | null;
  distributor_name: string | null;
  status: string;
  roles: string[];
  state: PersonState;
  invitation_expires_at: Date | null;
  version: number;
  created_at: Date;
  total: number;
}

const toPerson = (r: PersonRow) => ({
  id: r.id,
  displayName: r.display_name,
  contactEmail: r.contact_email,
  contactPhone: r.contact_phone,
  kind: r.kind,
  distributor: r.distributor_id ? { id: r.distributor_id, name: r.distributor_name ?? '' } : null,
  roles: r.roles,
  state: r.state,
  invitationExpiresAt: r.invitation_expires_at,
  version: r.version,
  createdAt: r.created_at,
});
export type Person = ReturnType<typeof toPerson>;

const ENGINEER_ROLES = ['engineer', 'distributor_engineer'];

/** One query for the list and the detail: state from the membership and its latest invitation. */
async function selectPeople(
  tx: Tx,
  scope: CallerScope,
  filter: PeopleQuery & { id?: string },
): Promise<PersonRow[]> {
  const search = filter.search ? `%${filter.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
  const offset = (filter.page - 1) * filter.pageSize;
  return tx.$queryRaw<PersonRow[]>`
    WITH people AS (
      SELECT m.id::text AS id, m.display_name, m.contact_email::text AS contact_email,
             m.contact_phone, m.kind, m.distributor_id::text AS distributor_id,
             d.name AS distributor_name, m.status, m.version, m.created_at,
             coalesce((SELECT array_agg(r.role ORDER BY r.role) FROM app.membership_roles r
                       WHERE r.membership_id = m.id), '{}') AS roles,
             inv.expires_at AS invitation_expires_at,
             CASE
               WHEN m.status = 'active' THEN 'active'
               WHEN m.status = 'suspended' THEN 'suspended'
               WHEN inv.expires_at IS NULL THEN 'not_invited'
               WHEN inv.accepted_at IS NULL AND inv.cancelled_at IS NULL AND inv.expires_at > now()
                 THEN 'invitation_sent'
               WHEN inv.accepted_at IS NULL AND inv.cancelled_at IS NULL AND inv.expires_at <= now()
                 THEN 'invitation_expired'
               ELSE 'invitation_cancelled'
             END AS state
      FROM app.memberships m
      LEFT JOIN app.distributors d ON d.tenant_id = m.tenant_id AND d.id = m.distributor_id
      LEFT JOIN LATERAL (
        SELECT i.expires_at, i.accepted_at, i.cancelled_at FROM app.invitations i
        WHERE i.membership_id = m.id ORDER BY i.created_at DESC, i.id DESC LIMIT 1
      ) inv ON true
      WHERE (${scope.distributorId}::uuid IS NULL OR m.distributor_id = ${scope.distributorId}::uuid)
        AND m.kind <> 'customer'
        AND (${filter.id ?? null}::uuid IS NULL OR m.id = ${filter.id ?? null}::uuid)
    )
    SELECT *, count(*) OVER ()::int AS total FROM people
    WHERE (${search}::text IS NULL OR display_name ILIKE ${search} OR contact_email ILIKE ${search})
      AND (${filter.state ?? null}::text IS NULL OR state = ${filter.state ?? null})
      AND (${filter.kind ?? null}::text IS NULL OR kind = ${filter.kind ?? null})
      AND (${filter.distributorId ?? null}::text IS NULL OR distributor_id = ${filter.distributorId ?? null})
      AND (${filter.role ?? null}::text IS NULL OR ${filter.role ?? null} = ANY(roles))
    ORDER BY display_name, id
    LIMIT ${filter.pageSize} OFFSET ${offset}`;
}

export class PeopleService {
  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
    private readonly invitations: InvitationsService,
  ) {}

  list(auth: RequestAuth, query: PeopleQuery) {
    const access = tenantAccess(auth);
    return withTenant(this.options.app, access.tenantId, async (tx) => {
      const scope = await callerScope(tx, auth);
      const rows = await selectPeople(tx, scope, query);
      return {
        items: rows.map(toPerson),
        total: rows[0]?.total ?? (query.page > 1 ? await this.count(tx, scope, query) : 0),
        page: query.page,
        pageSize: query.pageSize,
      };
    });
  }

  get(auth: RequestAuth, id: string): Promise<Person> {
    const access = tenantAccess(auth);
    return withTenant(this.options.app, access.tenantId, async (tx) => {
      const scope = await callerScope(tx, auth);
      const rows = await selectPeople(tx, scope, { id, page: 1, pageSize: 1 });
      if (!rows[0]) throw new AppError('NOT_FOUND', 'Person not found');
      return toPerson(rows[0]);
    });
  }

  /** Rule 1. created: false when this ID exists already with the same email (a repeat). */
  async create(
    auth: RequestAuth,
    input: NewPerson,
    requestId: string,
  ): Promise<{ id: string; created: boolean }> {
    const access = tenantAccess(auth);
    const email = normaliseEmail(input.email);
    const kind = (DISTRIBUTOR_ROLES as readonly string[]).includes(input.roles[0] ?? '')
      ? 'distributor'
      : 'staff';
    const allowed = kind === 'staff' ? STAFF_ROLES : DISTRIBUTOR_ROLES;
    if (!input.roles.every((r) => (allowed as readonly string[]).includes(r))) {
      throw new AppError('VALIDATION_FAILED', 'Staff and distributor roles cannot be mixed', [
        { path: 'roles', message: 'Choose staff roles or distributor roles, not both' },
      ]);
    }
    if (input.roles.some((r) => ENGINEER_ROLES.includes(r)) && !input.phone) {
      throw new AppError('VALIDATION_FAILED', 'Engineers need a mobile phone', [
        { path: 'phone', message: 'Engineers need a mobile phone number' },
      ]);
    }
    try {
      const result = await withTenant(this.options.app, access.tenantId, async (tx) => {
        const scope = await callerScope(tx, auth);
        if (input.roles.some((r) => !canAssignRole(scope.roles, r))) {
          throw new AppError('PERMISSION_DENIED', 'You cannot give this role');
        }
        // A distributor admin adds people only to their own distributor, from the session.
        const distributorId =
          kind === 'staff' ? undefined : (scope.distributorId ?? input.distributorId);
        if (kind === 'distributor') {
          if (!distributorId) {
            throw new AppError('VALIDATION_FAILED', 'Choose the distributor', [
              { path: 'distributorId', message: 'Choose the distributor' },
            ]);
          }
          if (
            scope.distributorId !== null &&
            input.distributorId !== undefined &&
            input.distributorId !== scope.distributorId
          ) {
            throw new AppError('NOT_FOUND', 'Distributor not found');
          }
          await this.activeDistributor(tx, distributorId);
        }
        const existing = await this.existingRepeat(tx, input.id, email);
        if (existing) return { outboxId: undefined, created: false };
        await insertMembership(tx, {
          id: input.id,
          tenantId: access.tenantId,
          displayName: input.name,
          contactEmail: email,
          kind,
          ...(distributorId !== undefined && { distributorId }),
          ...(input.phone && { contactPhone: input.phone }),
          createdBy: auth.userId,
        });
        for (const role of input.roles) {
          await tx.$executeRaw`
            INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role, created_by)
            VALUES (${access.tenantId}::uuid, ${input.id}::uuid, ${kind}, ${role}, ${auth.userId}::uuid)`;
        }
        await this.audit.record(
          tx,
          { tenantId: access.tenantId, userId: auth.userId, kind: 'user', requestId },
          {
            action: 'membership.create',
            entityType: 'membership',
            entityId: input.id,
            after: {
              display_name: input.name,
              kind,
              distributor_id: distributorId ?? null,
              roles: [...input.roles].sort(),
            },
          },
        );
        const outboxId = await this.invitations.issueInTx(
          tx,
          access.tenantId,
          auth.userId,
          { id: input.id, contact_email: email },
          requestId,
        );
        return { outboxId, created: true };
      });
      if (result.outboxId) await this.invitations.enqueue(result.outboxId);
      return { id: input.id, created: result.created };
    } catch (error) {
      // A repeated request that lost the race to insert: the first one created the person.
      if (isUniqueViolation(error)) {
        const repeat = await withTenant(this.options.app, access.tenantId, (tx) =>
          this.existingRepeat(tx, input.id, email),
        );
        if (repeat) return { id: input.id, created: false };
        if (isUniqueViolation(error, 'memberships_one_per_email_per_tenant')) {
          throw new AppError(
            'EMAIL_IN_USE_IN_TENANT',
            'This email is already used in your company',
          );
        }
        if (isUniqueViolation(error, 'memberships_pkey')) {
          throw new AppError('CONFLICT', 'Another person already has this ID; reload the form');
        }
      }
      throw error;
    }
  }

  /** Name, contact email, phone; the tenant admin may also move a person to another distributor. */
  update(auth: RequestAuth, id: string, patch: PersonPatch, requestId: string): Promise<Person> {
    const access = tenantAccess(auth);
    return withTenant(this.options.app, access.tenantId, async (tx) => {
      const scope = await callerScope(tx, auth);
      const target = await targetInScope(tx, scope, id, true);
      this.checkVersion(target, patch.version);
      const actor = { tenantId: access.tenantId, userId: auth.userId, requestId };
      if (patch.distributorId !== undefined && patch.distributorId !== target.distributor_id) {
        if (!hasPermission(scope.roles, 'memberships.change_distributor')) {
          throw new AppError(
            'PERMISSION_DENIED',
            'Only the administrator can move a person to another distributor',
          );
        }
        if (target.kind !== 'distributor') {
          throw new AppError('VALIDATION_FAILED', 'Only distributor users belong to a distributor');
        }
        await this.activeDistributor(tx, patch.distributorId);
        await tx.$executeRaw`
          UPDATE app.memberships SET distributor_id = ${patch.distributorId}::uuid, updated_at = now(),
            version = version + 1 WHERE id = ${id}::uuid`;
        await this.audit.record(
          tx,
          { ...actor, kind: 'user' },
          {
            action: 'membership.distributor_change',
            entityType: 'membership',
            entityId: id,
            before: { distributor_id: target.distributor_id },
            after: { distributor_id: patch.distributorId },
          },
        );
      }
      const name = patch.displayName ?? target.display_name;
      const phone = patch.contactPhone === undefined ? target.contact_phone : patch.contactPhone;
      if (name !== target.display_name || phone !== target.contact_phone) {
        if (phone === null && (await rolesOf(tx, id)).some((r) => ENGINEER_ROLES.includes(r))) {
          throw new AppError('VALIDATION_FAILED', 'Engineers need a mobile phone', [
            { path: 'contactPhone', message: 'Engineers need a mobile phone number' },
          ]);
        }
        await tx.$executeRaw`
          UPDATE app.memberships SET display_name = ${name}, contact_phone = ${phone},
            updated_at = now(), version = version + 1 WHERE id = ${id}::uuid`;
        await this.audit.record(
          tx,
          { ...actor, kind: 'user' },
          {
            action: 'membership.update',
            entityType: 'membership',
            entityId: id,
            before: { display_name: target.display_name, contact_phone: target.contact_phone },
            after: { display_name: name, contact_phone: phone },
          },
        );
      }
      if (patch.contactEmail !== undefined) {
        await this.invitations.changeContactEmailInTx(tx, actor, target, patch.contactEmail);
      }
      const rows = await selectPeople(tx, scope, { id, page: 1, pageSize: 1 });
      return toPerson(rows[0] as PersonRow);
    });
  }

  /** Rules 4 and 5: roles the caller may give and take, never their own, keeping one admin. */
  setRoles(auth: RequestAuth, id: string, roles: string[], requestId: string): Promise<Person> {
    const access = tenantAccess(auth);
    return withTenant(this.options.app, access.tenantId, async (tx) => {
      const scope = await callerScope(tx, auth);
      if (id === scope.membershipId) {
        throw new AppError('PERMISSION_DENIED', 'You cannot change your own roles');
      }
      await this.lockAdmins(tx, access.tenantId);
      const target = await targetInScope(tx, scope, id, true);
      const fitting = target.kind === 'staff' ? STAFF_ROLES : DISTRIBUTOR_ROLES;
      if (!roles.every((r) => (fitting as readonly string[]).includes(r))) {
        throw new AppError('VALIDATION_FAILED', 'These roles do not suit this person', [
          {
            path: 'roles',
            message: target.kind === 'staff' ? 'Choose staff roles' : 'Choose distributor roles',
          },
        ]);
      }
      const before = await rolesOf(tx, id);
      const added = roles.filter((r) => !before.includes(r));
      const removed = before.filter((r) => !roles.includes(r));
      if ([...added, ...removed].some((r) => !canAssignRole(scope.roles, r))) {
        throw new AppError('PERMISSION_DENIED', 'You cannot give or take this role');
      }
      if (removed.includes(ADMIN_ROLE) && target.status === 'active') {
        await this.keepOneAdmin(tx, id);
      }
      for (const role of removed) {
        await tx.$executeRaw`
          DELETE FROM app.membership_roles WHERE membership_id = ${id}::uuid AND role = ${role}`;
      }
      for (const role of added) {
        await tx.$executeRaw`
          INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role, created_by)
          VALUES (${access.tenantId}::uuid, ${id}::uuid, ${target.kind}, ${role}, ${auth.userId}::uuid)`;
      }
      if (added.length + removed.length > 0) {
        await tx.$executeRaw`
          UPDATE app.memberships SET updated_at = now(), version = version + 1 WHERE id = ${id}::uuid`;
        await this.audit.record(
          tx,
          { tenantId: access.tenantId, userId: auth.userId, kind: 'user', requestId },
          {
            action: 'membership.roles_change',
            entityType: 'membership',
            entityId: id,
            before: { roles: before },
            after: { roles: [...roles].sort() },
          },
        );
      }
      const rows = await selectPeople(tx, scope, { id, page: 1, pageSize: 1 });
      return toPerson(rows[0] as PersonRow);
    });
  }

  /** Rules 3, 4, 5, 6 and 10. Suspending is how a person is removed; nothing is deleted. */
  suspend(auth: RequestAuth, id: string, reason: string, requestId: string): Promise<Person> {
    return this.setStatus(auth, id, 'suspended', reason, requestId);
  }

  /** Tenant admin only (the endpoint's permission); needs a reason. */
  reactivate(auth: RequestAuth, id: string, reason: string, requestId: string): Promise<Person> {
    return this.setStatus(auth, id, 'active', reason, requestId);
  }

  private setStatus(
    auth: RequestAuth,
    id: string,
    status: 'active' | 'suspended',
    reason: string,
    requestId: string,
  ): Promise<Person> {
    const access = tenantAccess(auth);
    return withTenant(this.options.app, access.tenantId, async (tx) => {
      const scope = await callerScope(tx, auth);
      if (id === scope.membershipId) {
        throw new AppError('PERMISSION_DENIED', 'You cannot suspend or reactivate yourself');
      }
      // One status or role change of admins at a time for each tenant (rule 4).
      await this.lockAdmins(tx, access.tenantId);
      const target = await targetInScope(tx, scope, id, true);
      if (target.status === 'invited') {
        throw new AppError(
          'CONFLICT',
          'This person has not joined yet, so there is no account to suspend. Cancel the invitation, correct the details or send it again.',
          { reason: 'invited' },
        );
      }
      if (target.status === status) {
        throw new AppError('CONFLICT', `This person is already ${status}`);
      }
      if (status === 'suspended' && (await rolesOf(tx, id)).includes(ADMIN_ROLE)) {
        await this.keepOneAdmin(tx, id);
      }
      await tx.$executeRaw`
        UPDATE app.memberships SET status = ${status}, updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      await this.audit.record(
        tx,
        { tenantId: access.tenantId, userId: auth.userId, kind: 'user', requestId },
        {
          action: status === 'suspended' ? 'membership.suspend' : 'membership.reactivate',
          entityType: 'membership',
          entityId: id,
          reason,
          before: { status: target.status },
          after: { status },
        },
      );
      const rows = await selectPeople(tx, scope, { id, page: 1, pageSize: 1 });
      return toPerson(rows[0] as PersonRow);
    });
  }

  private async lockAdmins(tx: Tx, tenantId: string): Promise<void> {
    await tx.$executeRaw`
      SELECT pg_advisory_xact_lock(hashtextextended(${`tenant_admins:${tenantId}`}, 0))`;
  }

  /** Refuses when no other active tenant admin would remain. Call under lockAdmins(). */
  private async keepOneAdmin(tx: Tx, exceptId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM app.memberships m
      JOIN app.membership_roles r ON r.membership_id = m.id AND r.role = ${ADMIN_ROLE}
      WHERE m.status = 'active' AND m.id <> ${exceptId}::uuid`;
    if ((rows[0]?.n ?? 0) === 0) {
      throw new AppError(
        'CONFLICT',
        'This is the last active administrator. Make someone else an administrator first.',
        { reason: 'last_admin' },
      );
    }
  }

  private checkVersion(target: TargetMembership, version: number): void {
    if (target.version !== version) {
      throw new AppError('VERSION_CONFLICT', 'This person was changed by someone else', {
        currentVersion: target.version,
      });
    }
  }

  private async activeDistributor(tx: Tx, id: string): Promise<void> {
    const rows = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM app.distributors WHERE id = ${id}::uuid`;
    if (!rows[0]) throw new AppError('NOT_FOUND', 'Distributor not found');
    if (rows[0].status !== 'active') {
      throw new AppError('CONFLICT', 'This distributor is inactive. Reactivate it first.');
    }
  }

  private async existingRepeat(tx: Tx, id: string, email: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ contact_email: string }[]>`
      SELECT contact_email::text AS contact_email FROM app.memberships WHERE id = ${id}::uuid`;
    if (!rows[0]) return false;
    if (rows[0].contact_email !== email) {
      throw new AppError('CONFLICT', 'Another person already has this ID; reload the form');
    }
    return true;
  }

  private async count(tx: Tx, scope: CallerScope, query: PeopleQuery): Promise<number> {
    const rows = await selectPeople(tx, scope, { ...query, page: 1, pageSize: 1 });
    return rows[0]?.total ?? 0;
  }
}

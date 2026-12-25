import type { customerPersonPatchSchema, customerPersonSchema } from '@machinecare/shared';
import type { z } from 'zod';
import { canAssignRole } from '../../common/access/permissions.js';
import { type CallerScope, callerScope, tenantAccess } from '../../common/access/scope.js';
import type { AuditService } from '../../common/audit/audit.service.js';
import type { AuthServiceOptions, RequestAuth } from '../../common/auth/auth.service.js';
import { isUniqueViolation } from '../../common/db/errors.js';
import { insertMembership } from '../../common/db/inserts.js';
import type { Tx } from '../../common/db/prisma.js';
import { withTenant } from '../../common/db/transactions.js';
import { normaliseEmail } from '../../common/email.js';
import { AppError } from '../../common/errors/app-error.js';
import { CUSTOMER_SIGN_IN_LATER } from '../platform/invitations.service.js';
import type { Actor, CustomersService } from './customers.service.js';

// A customer's people (M2-11, FR-PORT-001 data part, BRD 5, D-060 rule 7, D-062; the owner's
// M2-11 rules 1-4). Customer memberships: kind `customer`, the customer's ID, roles
// `customer_admin` or `customer_user`, site limits (none means every site) and "can approve
// estimates". Registered now; they sign in with the customer portal (M5), so an invitation is
// refused and they never appear in sign-in or Choose organisation before then.
//
//  - Only the tenant admin gives customer roles (`roles.assign_customer`); distributor users
//    cannot. The customer must be in the caller's scope.
//  - A site limit must be a site of the person's own customer (the database's foreign key; the
//    API answers 404 first). A site-limited person sees only the machines their customer owns at
//    those sites, never the ones it only operates: the answer carries that warning.
//  - Every change is audited.

type PersonInput = z.infer<typeof customerPersonSchema>;
type PersonPatch = z.infer<typeof customerPersonPatchSchema>;

export const SITE_LIMIT_WARNING =
  'With site limits, this person sees only the machines the customer owns at those sites, not the machines the customer operates for someone else.';

export class CustomerPeopleService {
  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
  ) {}

  private actor(auth: RequestAuth, requestId: string): Actor {
    return { tenantId: tenantAccess(auth).tenantId, userId: auth.userId, requestId };
  }

  private async run<T>(auth: RequestAuth, fn: (tx: Tx, scope: CallerScope) => Promise<T>) {
    try {
      return await withTenant(this.options.app, tenantAccess(auth).tenantId, async (tx) =>
        fn(tx, await callerScope(tx, auth)),
      );
    } catch (error) {
      if (isUniqueViolation(error, 'memberships_one_per_email')) {
        throw new AppError('EMAIL_IN_USE_IN_TENANT', 'This email is already used in your company');
      }
      throw error;
    }
  }

  private checkRoles(scope: CallerScope, roles: readonly string[]) {
    if (roles.some((role) => !canAssignRole(scope.roles, role))) {
      throw new AppError('PERMISSION_DENIED', 'Only the tenant admin gives customer roles');
    }
  }

  /** Every site must belong to this customer; otherwise 404 (the FK would refuse it too). */
  private async checkSites(tx: Tx, customerId: string, siteIds: readonly string[]) {
    for (const siteId of siteIds) {
      const site = await this.customers.siteOf(tx, siteId);
      if (site.customerId !== customerId) throw new AppError('NOT_FOUND', 'Site not found');
    }
  }

  private async details(tx: Tx, customerId: string) {
    const people = await tx.$queryRaw<
      {
        id: string;
        display_name: string;
        contact_email: string;
        contact_phone: string | null;
        status: string;
        can_approve_estimates: boolean;
        version: number;
        roles: string[];
        site_ids: string[];
      }[]
    >`
      SELECT m.id::text AS id, m.display_name, m.contact_email::text AS contact_email, m.contact_phone,
             m.status, m.can_approve_estimates, m.version,
             coalesce((SELECT array_agg(r.role ORDER BY r.role) FROM app.membership_roles r
                       WHERE r.membership_id = m.id), '{}') AS roles,
             coalesce((SELECT array_agg(s.site_id::text ORDER BY s.site_id) FROM app.membership_sites s
                       WHERE s.membership_id = m.id), '{}') AS site_ids
      FROM app.memberships m
      WHERE m.kind = 'customer' AND m.customer_id = ${customerId}::uuid
      ORDER BY lower(m.display_name), m.id`;
    return people.map((p) => ({
      id: p.id,
      name: p.display_name,
      email: p.contact_email,
      phone: p.contact_phone,
      status: p.status,
      roles: p.roles,
      siteIds: p.site_ids,
      canApproveEstimates: p.can_approve_estimates,
      version: p.version,
      signIn: CUSTOMER_SIGN_IN_LATER,
      ...(p.site_ids.length > 0 && { warning: SITE_LIMIT_WARNING }),
    }));
  }

  list(auth: RequestAuth, customerId: string) {
    return this.run(auth, async (tx, scope) => {
      await this.customers.customerInScope(tx, scope, customerId);
      return this.details(tx, customerId);
    });
  }

  register(auth: RequestAuth, customerId: string, input: PersonInput, requestId: string) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      this.checkRoles(scope, input.roles);
      const customer = await this.customers.customerInScope(tx, scope, customerId);
      if (customer.status !== 'active') {
        throw new AppError('CONFLICT', 'This customer is inactive');
      }
      const existing = await tx.$queryRaw<{ customer_id: string | null }[]>`
        SELECT customer_id::text AS customer_id FROM app.memberships WHERE id = ${input.id}::uuid`;
      if (existing[0]) {
        if (existing[0].customer_id !== customerId) {
          throw new AppError('CONFLICT', 'Another person already has this ID; reload the form');
        }
        return { id: input.id, created: false };
      }
      await this.checkSites(tx, customerId, input.siteIds);
      await insertMembership(tx, {
        id: input.id,
        tenantId: actor.tenantId,
        displayName: input.name,
        contactEmail: input.email,
        ...(input.phone && { contactPhone: input.phone }),
        kind: 'customer',
        customerId,
        // A customer admin approves estimates by default (BRD 9.6).
        canApproveEstimates: input.canApproveEstimates ?? input.roles.includes('customer_admin'),
        createdBy: actor.userId,
      });
      for (const role of input.roles) {
        await tx.$executeRaw`
          INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role, created_by)
          VALUES (${actor.tenantId}::uuid, ${input.id}::uuid, 'customer', ${role}, ${actor.userId}::uuid)`;
      }
      for (const siteId of input.siteIds) {
        await tx.$executeRaw`
          INSERT INTO app.membership_sites (tenant_id, membership_id, customer_id, site_id, created_by)
          VALUES (${actor.tenantId}::uuid, ${input.id}::uuid, ${customerId}::uuid, ${siteId}::uuid,
                  ${actor.userId}::uuid)`;
      }
      await this.audit.record(
        tx,
        { ...actor, kind: 'user' },
        {
          action: 'membership.create',
          entityType: 'membership',
          entityId: input.id,
          after: {
            kind: 'customer',
            customer_id: customerId,
            email: normaliseEmail(input.email),
            roles: input.roles,
            site_ids: input.siteIds,
          },
        },
      );
      return {
        id: input.id,
        created: true,
        ...(input.siteIds.length > 0 && { warning: SITE_LIMIT_WARNING }),
      };
    });
  }

  update(auth: RequestAuth, membershipId: string, patch: PersonPatch, requestId: string) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const rows = await tx.$queryRaw<
        {
          customer_id: string | null;
          kind: string;
          version: number;
          can_approve_estimates: boolean;
        }[]
      >`SELECT customer_id::text AS customer_id, kind, version, can_approve_estimates
        FROM app.memberships WHERE id = ${membershipId}::uuid FOR UPDATE`;
      const row = rows[0];
      if (!row || row.kind !== 'customer' || row.customer_id === null) {
        throw new AppError('NOT_FOUND', 'Person not found');
      }
      await this.customers.customerInScope(tx, scope, row.customer_id);
      if (row.version !== patch.version) {
        throw new AppError('VERSION_CONFLICT', 'This person was changed by someone else', {
          currentVersion: row.version,
        });
      }
      const before = (await this.details(tx, row.customer_id)).find((p) => p.id === membershipId);
      if (patch.roles) {
        this.checkRoles(scope, [...patch.roles, ...(before?.roles ?? [])]);
        await tx.$executeRaw`DELETE FROM app.membership_roles WHERE membership_id = ${membershipId}::uuid`;
        for (const role of patch.roles) {
          await tx.$executeRaw`
            INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role, created_by)
            VALUES (${actor.tenantId}::uuid, ${membershipId}::uuid, 'customer', ${role}, ${actor.userId}::uuid)`;
        }
      } else {
        this.checkRoles(scope, before?.roles ?? []);
      }
      if (patch.siteIds) {
        await this.checkSites(tx, row.customer_id, patch.siteIds);
        await tx.$executeRaw`DELETE FROM app.membership_sites WHERE membership_id = ${membershipId}::uuid`;
        for (const siteId of patch.siteIds) {
          await tx.$executeRaw`
            INSERT INTO app.membership_sites (tenant_id, membership_id, customer_id, site_id, created_by)
            VALUES (${actor.tenantId}::uuid, ${membershipId}::uuid, ${row.customer_id}::uuid, ${siteId}::uuid,
                    ${actor.userId}::uuid)`;
        }
      }
      await tx.$executeRaw`
        UPDATE app.memberships SET
          can_approve_estimates = ${patch.canApproveEstimates ?? row.can_approve_estimates},
          updated_at = now(), version = version + 1
        WHERE id = ${membershipId}::uuid`;
      const after = (await this.details(tx, row.customer_id)).find((p) => p.id === membershipId);
      await this.audit.record(
        tx,
        { ...actor, kind: 'user' },
        {
          action: 'membership.update',
          entityType: 'membership',
          entityId: membershipId,
          before: before && {
            roles: before.roles,
            site_ids: before.siteIds,
            can_approve_estimates: before.canApproveEstimates,
          },
          after: after && {
            roles: after.roles,
            site_ids: after.siteIds,
            can_approve_estimates: after.canApproveEstimates,
          },
        },
      );
      return after;
    });
  }

  /** Rule 3: customer people are invited with the portal; refused until then. */
  invite(auth: RequestAuth, membershipId: string) {
    return this.run(auth, async (tx, scope) => {
      const rows = await tx.$queryRaw<{ customer_id: string | null }[]>`
        SELECT customer_id::text AS customer_id FROM app.memberships
        WHERE id = ${membershipId}::uuid AND kind = 'customer'`;
      const customerId = rows[0]?.customer_id;
      if (!customerId) throw new AppError('NOT_FOUND', 'Person not found');
      await this.customers.customerInScope(tx, scope, customerId);
      throw new AppError('CONFLICT', CUSTOMER_SIGN_IN_LATER);
    });
  }
}

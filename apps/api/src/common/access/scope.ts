import type { RequestAuth } from '../auth/auth.service.js';
import type { Tx } from '../db/prisma.js';
import { AppError } from '../errors/app-error.js';

// AccessScope (architecture 4.2, 4.3): who the caller is within their tenant, read from the
// database with the session's membership, never from request input. A distributor user's
// queries are limited to their own distributor; staff see the whole tenant. Each module applies
// the scope to its own records and answers 404 outside it.

export interface CallerScope {
  tenantId: string;
  membershipId: string;
  roles: readonly string[];
  kind: 'staff' | 'distributor';
  /** Set only for a distributor user: every query is limited to it. */
  distributorId: string | null;
}

export function tenantAccess(auth: RequestAuth) {
  if (auth.access?.kind !== 'tenant') {
    throw new AppError('TENANT_NOT_CHOSEN', 'Choose an organisation first');
  }
  return auth.access;
}

/**
 * The scope of a person's active membership in the transaction's tenant, without a session:
 * for work done later on their behalf, such as an import's dry run in the worker (M2-10).
 * undefined when they have no active staff or distributor membership there any more.
 */
export async function scopeOfUser(
  tx: Tx,
  tenantId: string,
  userId: string,
): Promise<CallerScope | undefined> {
  const rows = await tx.$queryRaw<
    {
      id: string;
      kind: 'staff' | 'distributor';
      distributor_id: string | null;
      roles: string[];
    }[]
  >`
    SELECT m.id::text AS id, m.kind, m.distributor_id::text AS distributor_id,
           coalesce(array_agg(r.role) FILTER (WHERE r.role IS NOT NULL), '{}') AS roles
    FROM app.memberships m LEFT JOIN app.membership_roles r ON r.membership_id = m.id
    WHERE m.user_id = ${userId}::uuid AND m.status = 'active' AND m.kind IN ('staff', 'distributor')
    GROUP BY m.id`;
  const m = rows[0];
  if (!m) return undefined;
  return {
    tenantId,
    membershipId: m.id,
    roles: m.roles,
    kind: m.kind,
    distributorId: m.kind === 'distributor' ? m.distributor_id : null,
  };
}

export async function callerScope(tx: Tx, auth: RequestAuth): Promise<CallerScope> {
  const access = tenantAccess(auth);
  const rows = await tx.$queryRaw<
    { kind: 'staff' | 'distributor'; distributor_id: string | null }[]
  >`
    SELECT kind, distributor_id::text AS distributor_id
    FROM app.memberships WHERE id = ${access.membershipId}::uuid`;
  const caller = rows[0];
  if (!caller) throw new AppError('TENANT_NOT_CHOSEN', 'Choose an organisation first');
  return {
    tenantId: access.tenantId,
    membershipId: access.membershipId,
    roles: access.roles,
    kind: caller.kind,
    distributorId: caller.kind === 'distributor' ? caller.distributor_id : null,
  };
}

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

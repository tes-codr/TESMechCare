import type { RequestAuth } from '../../common/auth/auth.service.js';
import type { Tx } from '../../common/db/prisma.js';
import { AppError } from '../../common/errors/app-error.js';

// AccessScope for memberships (architecture 4.2, 4.3; M1-11 rule 6): a distributor admin sees
// and changes only their own distributor's memberships; staff see all of the tenant's. Out of
// scope answers NOT_FOUND (404), never 403. The caller's kind and distributor are read from
// the database with the session's membership, never from request input.

export interface TargetMembership {
  id: string;
  display_name: string;
  contact_email: string;
  contact_phone: string | null;
  status: string;
  user_id: string | null;
  kind: 'staff' | 'distributor';
  distributor_id: string | null;
  version: number;
}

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

export function inScope(scope: CallerScope, target: Pick<TargetMembership, 'distributor_id'>) {
  return scope.distributorId === null || target.distributor_id === scope.distributorId;
}

/** The membership if the caller may act on it, else NOT_FOUND; with `lock`, the row is locked. */
export async function targetInScope(
  tx: Tx,
  scope: CallerScope,
  membershipId: string,
  lock: boolean,
): Promise<TargetMembership> {
  const rows = lock
    ? await tx.$queryRaw<TargetMembership[]>`
        SELECT id::text AS id, display_name, contact_email::text AS contact_email, contact_phone,
               status, user_id::text AS user_id, kind, distributor_id::text AS distributor_id,
               version
        FROM app.memberships WHERE id = ${membershipId}::uuid FOR UPDATE`
    : await tx.$queryRaw<TargetMembership[]>`
        SELECT id::text AS id, display_name, contact_email::text AS contact_email, contact_phone,
               status, user_id::text AS user_id, kind, distributor_id::text AS distributor_id,
               version
        FROM app.memberships WHERE id = ${membershipId}::uuid`;
  const target = rows[0];
  if (!target || !inScope(scope, target)) throw new AppError('NOT_FOUND', 'Person not found');
  return target;
}

export async function rolesOf(tx: Tx, membershipId: string): Promise<string[]> {
  const rows = await tx.$queryRaw<{ role: string }[]>`
    SELECT role FROM app.membership_roles WHERE membership_id = ${membershipId}::uuid ORDER BY role`;
  return rows.map((r) => r.role);
}

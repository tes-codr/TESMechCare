import { randomUUID } from 'node:crypto';
import type { Tx } from './prisma.js';

// D-066: the only way to insert into memberships and audit_log. Prisma's create() sends every
// schema @default itself, including memberships.status (D-062) and audit_log.at (D-064), which
// no application role may set, so those calls are refused. These functions leave both columns
// out so the database always sets them, take only parameterised values, and run inside the
// caller's transaction (withTenant(), withSignIn() or a platform transaction). The ID is made
// here, not with RETURNING, because mc_auth may insert audit entries but not read them.
// ESLint blocks Prisma create/upsert on both models outside src/common/db.

export interface NewMembership {
  tenantId: string;
  displayName: string;
  contactEmail: string;
  kind: 'staff' | 'distributor';
  /** Required for distributor memberships, absent for staff (table CHECK). */
  distributorId?: string;
  canApproveEstimates?: boolean;
  createdBy?: string;
}

/** Inserts an invited membership with no user (D-062) and returns its ID. */
export async function insertMembership(tx: Tx, m: NewMembership): Promise<string> {
  const id = randomUUID();
  await tx.$executeRaw`
    INSERT INTO app.memberships
      (id, tenant_id, display_name, contact_email, kind, distributor_id, can_approve_estimates,
       created_by)
    VALUES
      (${id}::uuid, ${m.tenantId}::uuid, ${m.displayName}, ${m.contactEmail}::app.citext,
       ${m.kind}, ${m.distributorId ?? null}::uuid, ${m.canApproveEstimates ?? false}::boolean,
       ${m.createdBy ?? null}::uuid)`;
  return id;
}

export interface NewAuditEntry {
  /** NULL only for platform and sign-in events; row-level security checks it per role. */
  tenantId: string | null;
  actorUserId?: string;
  actorKind: 'user' | 'system' | 'platform_admin';
  action: string;
  entityType?: string;
  entityId?: string;
  reason?: string;
  before?: unknown;
  after?: unknown;
  requestId?: string;
  underGracePolicy?: boolean;
}

const json = (value: unknown): string | null =>
  value === undefined ? null : JSON.stringify(value);

/** Inserts an audit entry stamped with the database time (D-064) and returns its ID. */
export async function insertAuditEntry(tx: Tx, e: NewAuditEntry): Promise<string> {
  const id = randomUUID();
  await tx.$executeRaw`
    INSERT INTO app.audit_log
      (id, tenant_id, actor_user_id, actor_kind, action, entity_type, entity_id, reason,
       before, after, request_id, under_grace_policy)
    VALUES
      (${id}::uuid, ${e.tenantId}::uuid, ${e.actorUserId ?? null}::uuid, ${e.actorKind},
       ${e.action}, ${e.entityType ?? null}, ${e.entityId ?? null}::uuid, ${e.reason ?? null},
       ${json(e.before)}::jsonb, ${json(e.after)}::jsonb, ${e.requestId ?? null},
       ${e.underGracePolicy ?? false}::boolean)`;
  return id;
}

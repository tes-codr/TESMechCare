import { randomUUID } from 'node:crypto';
import { normaliseEmail } from '../email.js';
import type { Tx } from './prisma.js';

// D-066: the only way to insert into memberships, audit_log and auth_email_outbox (D-069). Prisma's create() sends every
// schema @default itself, including memberships.status (D-062) and audit_log.at (D-064), which
// no application role may set, so those calls are refused. These functions leave both columns
// out so the database always sets them, take only parameterised values, and run inside the
// caller's transaction (withTenant(), withSignIn() or a platform transaction). The ID is made
// here, not with RETURNING, because mc_auth may insert audit entries but not read them.
// ESLint blocks Prisma create/upsert on both models outside src/common/db.

export interface NewMembership {
  /** Made by the browser when a form opens, so a repeated request finds the same row (M1-11). */
  id?: string;
  tenantId: string;
  displayName: string;
  contactEmail: string;
  kind: 'staff' | 'distributor' | 'customer';
  /** Required for distributor memberships, absent for staff (table CHECK). */
  distributorId?: string;
  /** Required for customer memberships (M2-11), absent otherwise (table CHECK). */
  customerId?: string;
  /** E.164, such as +919876543210. Contact only, never a sign-in name (D-072). */
  contactPhone?: string;
  canApproveEstimates?: boolean;
  createdBy?: string;
}

/**
 * Inserts an invited membership with no user (D-062) and returns its ID. The email is stored
 * lower-case and trimmed; one membership per email per tenant (D-072): a duplicate fails with
 * a unique violation on memberships_one_per_email_per_tenant.
 */
export async function insertMembership(tx: Tx, m: NewMembership): Promise<string> {
  const id = m.id ?? randomUUID();
  await tx.$executeRaw`
    INSERT INTO app.memberships
      (id, tenant_id, display_name, contact_email, contact_phone, kind, distributor_id, customer_id,
       can_approve_estimates, created_by)
    VALUES
      (${id}::uuid, ${m.tenantId}::uuid, ${m.displayName}, ${normaliseEmail(m.contactEmail)}::app.citext,
       ${m.contactPhone ?? null}, ${m.kind}, ${m.distributorId ?? null}::uuid, ${m.customerId ?? null}::uuid,
       ${m.canApproveEstimates ?? false}::boolean, ${m.createdBy ?? null}::uuid)`;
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

export interface NewAuthEmail {
  /** Made by the caller, because the encrypted payload is bound to it (D-069). */
  id: string;
  kind:
    | 'invitation'
    | 'password_reset'
    | 'email_change_confirm'
    | 'email_change_notice'
    | 'mfa_reset_notice';
  toEmail: string;
  payload: { keyId: string; payload: Buffer } | null;
  tokenExpiresAt: Date | null;
}

/**
 * Queues a sign-in email row (D-049, D-069). Leaves created_at, attempts and next_attempt_at
 * to the database, which no inserting role may set. Row-level security decides which role
 * may queue which kind. Use queueAuthEmail() in src/common/auth-email, which encrypts.
 */
export async function insertAuthEmail(tx: Tx, e: NewAuthEmail): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO app.auth_email_outbox
      (id, kind, to_email, payload_enc, payload_key_id, token_expires_at)
    VALUES
      (${e.id}::uuid, ${e.kind}, ${e.toEmail}::app.citext, ${e.payload?.payload ?? null}::bytea,
       ${e.payload?.keyId ?? null}, ${e.tokenExpiresAt}::timestamptz)`;
}

const json = (value: unknown): string | null =>
  value === undefined ? null : JSON.stringify(value);

/**
 * Inserts the `operating_hours` reading parameter for a new tenant (M2, D-077), the only one
 * mc_platform may insert (policy). mc_platform may set only some columns, so this leaves the
 * rest (active, timestamps, version) to the database, as Prisma create() would not.
 */
export async function insertOperatingHoursParameter(
  tx: Tx,
  tenantId: string,
  createdBy?: string,
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO app.reading_parameters (tenant_id, code, name, unit, increasing, created_by)
    VALUES (${tenantId}::uuid, 'operating_hours', 'Operating hours', 'h', true,
            ${createdBy ?? null}::uuid)`;
}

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

import { Injectable } from '@nestjs/common';
import { insertAuditEntry } from '../db/inserts.js';
import type { Tx } from '../db/prisma.js';
import { redact } from '../redact.js';

// audit.record(tx, …) writes the audit entry in the caller's transaction, so the entry and the
// change commit or roll back together (FR-PLT-005, BRD 15). The database sets the time
// (D-064). Secret-named fields in before/after are redacted before they are stored.

export interface AuditActor {
  /** NULL only for platform and sign-in events (row-level security checks it per role). */
  tenantId: string | null;
  userId?: string;
  kind: 'user' | 'system' | 'platform_admin';
  requestId?: string;
  underGracePolicy?: boolean;
}

export interface AuditChange {
  /** Dotted lower-case name, entity first: `membership.invite`, `tenant_settings.update`. */
  action: string;
  entityType?: string;
  entityId?: string;
  reason?: string;
  before?: unknown;
  after?: unknown;
}

const ACTION = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;

@Injectable()
export class AuditService {
  /** Writes one audit entry in `tx` and returns its ID. */
  async record(tx: Tx, actor: AuditActor, change: AuditChange): Promise<string> {
    if (!ACTION.test(change.action)) {
      throw new Error(`Audit action must be dotted lower-case, such as "membership.invite"`);
    }
    return insertAuditEntry(tx, {
      tenantId: actor.tenantId,
      actorKind: actor.kind,
      action: change.action,
      ...(actor.userId !== undefined && { actorUserId: actor.userId }),
      ...(actor.requestId !== undefined && { requestId: actor.requestId }),
      ...(actor.underGracePolicy !== undefined && { underGracePolicy: actor.underGracePolicy }),
      ...(change.entityType !== undefined && { entityType: change.entityType }),
      ...(change.entityId !== undefined && { entityId: change.entityId }),
      ...(change.reason !== undefined && { reason: change.reason }),
      ...(change.before !== undefined && { before: redact(change.before) }),
      ...(change.after !== undefined && { after: redact(change.after) }),
    });
  }
}

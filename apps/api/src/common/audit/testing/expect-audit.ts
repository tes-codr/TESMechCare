import type { Tx } from '../../db/prisma.js';

// Test helper for every task that writes audit entries (M1-5 (a)): asserts that an action
// wrote exactly one matching entry. Call it with a transaction that can read the entry:
// withTenant() for tenant entries, an mc_platform transaction for platform entries.

export interface AuditMatch {
  action: string;
  entityType?: string;
  entityId?: string;
  actorUserId?: string;
  /** Defaults to "any tenant the transaction can see". */
  tenantId?: string | null;
}

export type AuditRow = Awaited<ReturnType<Tx['audit_log']['findFirstOrThrow']>>;

export async function findAuditEntries(tx: Tx, match: AuditMatch): Promise<AuditRow[]> {
  return tx.audit_log.findMany({
    where: {
      action: match.action,
      ...(match.entityType !== undefined && { entity_type: match.entityType }),
      ...(match.entityId !== undefined && { entity_id: match.entityId }),
      ...(match.actorUserId !== undefined && { actor_user_id: match.actorUserId }),
      ...(match.tenantId !== undefined && { tenant_id: match.tenantId }),
    },
    orderBy: { at: 'asc' },
  });
}

/** Returns the single matching entry; throws when there is none or more than one. */
export async function expectAuditEntry(tx: Tx, match: AuditMatch): Promise<AuditRow> {
  const rows = await findAuditEntries(tx, match);
  if (rows.length !== 1) {
    throw new Error(
      `Expected exactly one audit entry matching ${JSON.stringify(match)}, found ${rows.length}`,
    );
  }
  return rows[0] as AuditRow;
}

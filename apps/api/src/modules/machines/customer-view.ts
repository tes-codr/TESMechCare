import type { Tx } from '../../common/db/prisma.js';

// What a customer sees of a machine (M2-7 rule 4, D-051), one rule for the customer screens to
// come (M2-11 people, M5 portal):
//  - a machine only while the customer owns or operates it, so a previous owner or operator
//    sees nothing once a transfer applies;
//  - of its timeline, the entries written while it was the customer (customer_id), and older
//    entries flagged for the service summary;
//  - of its documents, those stored with the customer, and those staff kept after a transfer.
// Customer sessions arrive in M5; the rule is tested now at service level.

export async function customerSeesMachine(tx: Tx, customerId: string, machineId: string) {
  const rows = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT true AS ok FROM app.machines
    WHERE id = ${machineId}::uuid
      AND (customer_id = ${customerId}::uuid OR operator_customer_id = ${customerId}::uuid)`;
  return rows[0]?.ok === true;
}

export async function customerTimeline(tx: Tx, customerId: string, machineId: string) {
  if (!(await customerSeesMachine(tx, customerId, machineId))) return [];
  return tx.$queryRaw<{ id: string; kind: string; summary: string; observed_at: Date }[]>`
    SELECT id::text AS id, kind, summary, observed_at FROM app.machine_activity_events
    WHERE machine_id = ${machineId}::uuid
      AND (customer_id = ${customerId}::uuid OR in_service_summary)
    ORDER BY observed_at, id`;
}

export async function customerDocuments(tx: Tx, customerId: string, machineId: string) {
  if (!(await customerSeesMachine(tx, customerId, machineId))) return [];
  return tx.$queryRaw<{ id: string; title: string }[]>`
    SELECT id::text AS id, title FROM app.attachments
    WHERE machine_id = ${machineId}::uuid AND removed_at IS NULL
      AND (customer_id = ${customerId}::uuid OR kept_after_transfer)
    ORDER BY created_at, id`;
}

// --- a customer's person (M2-11): their membership's site limits -----------------------------

export interface CustomerPersonScope {
  customerId: string;
  /** Empty: every site of the customer. */
  siteIds: string[];
}

/** The customer and site limits of a customer membership; undefined for any other kind. */
export async function customerPersonScope(
  tx: Tx,
  membershipId: string,
): Promise<CustomerPersonScope | undefined> {
  const rows = await tx.$queryRaw<{ customer_id: string; site_ids: string[] }[]>`
    SELECT m.customer_id::text AS customer_id,
           coalesce((SELECT array_agg(s.site_id::text) FROM app.membership_sites s
                     WHERE s.membership_id = m.id), '{}') AS site_ids
    FROM app.memberships m
    WHERE m.id = ${membershipId}::uuid AND m.kind = 'customer' AND m.status = 'active'`;
  const row = rows[0];
  return row ? { customerId: row.customer_id, siteIds: row.site_ids } : undefined;
}

/**
 * The machines a customer's person may see (architecture 4.2): those their customer currently
 * owns or operates; with site limits, only those it owns at those sites, never operated ones.
 * A previous owner or operator sees nothing.
 */
export async function machinesForCustomerPerson(
  tx: Tx,
  scope: CustomerPersonScope,
): Promise<string[]> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM app.machines
    WHERE CASE WHEN cardinality(${scope.siteIds}::uuid[]) = 0
               THEN customer_id = ${scope.customerId}::uuid
                    OR operator_customer_id = ${scope.customerId}::uuid
               ELSE customer_id = ${scope.customerId}::uuid AND site_id = ANY(${scope.siteIds}::uuid[])
          END
    ORDER BY id`;
  return rows.map((r) => r.id);
}

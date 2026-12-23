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

import type { Tx } from '../../common/db/prisma.js';

// The machine timeline (trade-off 9; shown in M2-8). Every entry stores the customer it belongs
// to at the time (D-051): the owner when it was written. A person's entry names the user; the
// ownership job's entries are the system's.

export interface EventActor {
  tenantId: string;
  /** null for the system (the ownership job). */
  userId: string | null;
}

export async function writeMachineEvent(
  tx: Tx,
  actor: EventActor,
  machine: { id: string; customerId: string },
  kind: string,
  summary: string,
  ref?: { type: string; id: string },
  /** Where it came from; a person's action is `manual`, the job's `system`. */
  source?: 'import',
): Promise<void> {
  await tx.$executeRaw`
    INSERT INTO app.machine_activity_events (tenant_id, machine_id, customer_id, kind, source_type,
                                             observed_at, actor_user_id, actor_kind, ref_type, ref_id,
                                             summary, created_by)
    VALUES (${actor.tenantId}::uuid, ${machine.id}::uuid, ${machine.customerId}::uuid, ${kind},
            ${source ?? (actor.userId === null ? 'system' : 'manual')}, now(), ${actor.userId}::uuid,
            ${actor.userId === null ? 'system' : 'user'}, ${ref?.type ?? null}, ${ref?.id ?? null}::uuid,
            ${summary.slice(0, 500)}, ${actor.userId}::uuid)`;
}

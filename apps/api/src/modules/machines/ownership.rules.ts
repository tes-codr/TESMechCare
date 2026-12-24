import type { AuditService } from '../../common/audit/audit.service.js';
import type { Tx } from '../../common/db/prisma.js';
import { customerStatus, siteOf } from '../customers/customer-lookups.js';
import { type EventActor, writeMachineEvent } from './machine-events.js';

// Owner and operator changes (M2-7, FR-MCH-003, D-020, D-026, D-051, D-077), one set of rules
// for a change made now (OwnershipService) and a waiting change the hourly job applies
// (ownership.job.ts). Everything runs inside the caller's transaction, after the machine row is
// locked, so a person and the job, or two runs of the job, never apply one change twice.
//
// A change is planned against the machine as it is: the new site must belong to the new owner
// (or to the operator who remains); the paying customer resets to the owner when it is no
// longer the owner or the operator (D-026). A waiting change also names the customer it
// replaces; if the machine no longer matches when it is due, the job cancels it for review
// (owner's M2-7 change: a cancelled change can never apply).

export interface MachineState {
  id: string;
  customer_id: string;
  operator_customer_id: string | null;
  paying_customer_id: string;
  site_id: string;
  site_customer_id: string;
  approval_status: string;
  lifecycle_status: string;
  version: number;
}

export interface ChangeRequest {
  kind: 'owner' | 'operator';
  /** The new owner, or the new operator (null removes the operator). */
  toCustomerId: string | null;
  /** A site of the new customer; null keeps the current site. */
  toSiteId: string | null;
}

export interface WaitingChange extends ChangeRequest {
  id: string;
  machineId: string;
  fromCustomerId: string | null;
  reason: string;
}

export interface Placement {
  customerId: string;
  operatorId: string | null;
  siteId: string;
  siteCustomerId: string;
  payingId: string;
  /** The payer stopped being owner or operator and goes back to the owner (D-026). */
  payerReset: boolean;
}

export type Plan = { ok: true; next: Placement } | { ok: false; why: string; path: string };

const RETIRED = ['retired', 'replaced'];

export class OwnershipRules {
  constructor(private readonly audit: AuditService) {}

  /** Locks the machine row for the rest of the transaction and reads it. */
  async lockMachine(tx: Tx, id: string): Promise<MachineState | undefined> {
    const rows = await tx.$queryRaw<MachineState[]>`
      SELECT id::text AS id, customer_id::text AS customer_id,
             operator_customer_id::text AS operator_customer_id,
             paying_customer_id::text AS paying_customer_id, site_id::text AS site_id,
             site_customer_id::text AS site_customer_id, approval_status, lifecycle_status, version
      FROM app.machines WHERE id = ${id}::uuid FOR UPDATE`;
    return rows[0];
  }

  /** Why a machine cannot be transferred, replaced or retired, if it cannot (answer 5). */
  static blocked(m: MachineState): string | null {
    if (m.approval_status === 'pending') return 'This machine is waiting for approval';
    if (m.approval_status === 'rejected') return 'This machine was rejected';
    if (RETIRED.includes(m.lifecycle_status)) {
      return `This machine is ${m.lifecycle_status} and can no longer be changed`;
    }
    return null;
  }

  /** The machine after the change, or why it cannot apply to the machine as it is. */
  async plan(tx: Tx, m: MachineState, change: ChangeRequest): Promise<Plan> {
    const owner = change.kind === 'owner' ? (change.toCustomerId ?? m.customer_id) : m.customer_id;
    let operator =
      change.kind === 'operator' ? change.toCustomerId : (m.operator_customer_id ?? null);
    // A new owner that was the operator stops being the operator.
    if (change.kind === 'owner' && operator === owner) operator = null;
    if (change.kind === 'owner' && owner === m.customer_id) {
      return { ok: false, why: 'This customer already owns the machine', path: 'toCustomerId' };
    }
    if (change.kind === 'operator') {
      if (operator === owner) {
        return {
          ok: false,
          why: 'The operator must be a different customer from the owner',
          path: 'operatorCustomerId',
        };
      }
      if (operator === m.operator_customer_id) {
        return {
          ok: false,
          why:
            operator === null
              ? 'The machine has no operator'
              : 'This customer already operates the machine',
          path: 'operatorCustomerId',
        };
      }
    }
    const changed = change.toCustomerId;
    if (changed !== null && (await customerStatus(tx, changed)) !== 'active') {
      return {
        ok: false,
        why: 'The new customer is inactive or no longer exists',
        path: change.kind === 'owner' ? 'toCustomerId' : 'operatorCustomerId',
      };
    }
    let siteId = m.site_id;
    let siteCustomerId = m.site_customer_id;
    if (change.toSiteId !== null) {
      const site = await siteOf(tx, change.toSiteId);
      // Removing the operator moves the machine to a site of the owner.
      const expected = changed ?? owner;
      if (site.customerId !== expected) {
        return {
          ok: false,
          why:
            changed === null ? 'Choose a site of the owner' : 'Choose a site of the new customer',
          path: change.kind === 'owner' ? 'toSiteId' : 'siteId',
        };
      }
      if (site.status !== 'active') {
        return { ok: false, why: 'The new site is inactive', path: 'toSiteId' };
      }
      siteId = change.toSiteId;
      siteCustomerId = site.customerId;
    }
    if (siteCustomerId !== owner && siteCustomerId !== operator) {
      return {
        ok: false,
        why: "The machine's site would no longer belong to the owner or the operator. Choose its new site.",
        path: change.kind === 'owner' ? 'toSiteId' : 'siteId',
      };
    }
    const payerStays = m.paying_customer_id === owner || m.paying_customer_id === operator;
    return {
      ok: true,
      next: {
        customerId: owner,
        operatorId: operator,
        siteId,
        siteCustomerId,
        payingId: payerStays ? m.paying_customer_id : owner,
        payerReset: !payerStays,
      },
    };
  }

  /** For a due waiting change: why it no longer fits the machine, or null when it still does. */
  async stale(tx: Tx, m: MachineState, change: WaitingChange): Promise<string | null> {
    const blocked = OwnershipRules.blocked(m);
    if (blocked) return blocked;
    const current = change.kind === 'owner' ? m.customer_id : m.operator_customer_id;
    if (current !== change.fromCustomerId) {
      return change.kind === 'owner'
        ? 'The owner is no longer the one named when the change was scheduled'
        : 'The operator is no longer the one named when the change was scheduled';
    }
    const plan = await this.plan(tx, m, change);
    return plan.ok ? null : plan.why;
  }

  /**
   * Applies a planned change: the machine row, the history row (the waiting one, or a new one
   * applied now), the payer reset when needed, audit and timeline entries.
   */
  async apply(
    tx: Tx,
    actor: EventActor & { requestId?: string },
    m: MachineState,
    change: ChangeRequest & { id: string | null; reason: string },
    next: Placement,
    now: Date,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE app.machines SET customer_id = ${next.customerId}::uuid,
        operator_customer_id = ${next.operatorId}::uuid, paying_customer_id = ${next.payingId}::uuid,
        site_id = ${next.siteId}::uuid, site_customer_id = ${next.siteCustomerId}::uuid,
        updated_at = now(), version = version + 1
      WHERE id = ${m.id}::uuid`;
    const from = change.kind === 'owner' ? m.customer_id : m.operator_customer_id;
    if (change.id === null) {
      await tx.$executeRaw`
        INSERT INTO app.machine_ownership_history (tenant_id, machine_id, kind, from_customer_id,
          to_customer_id, from_site_id, to_site_id, effective_at, applied_at, reason, created_by)
        VALUES (${actor.tenantId}::uuid, ${m.id}::uuid, ${change.kind}, ${from}::uuid,
          ${change.toCustomerId}::uuid, ${m.site_customer_id === from ? m.site_id : null}::uuid,
          ${change.toCustomerId === null ? null : change.toSiteId}::uuid, ${now}::timestamptz,
          ${now}::timestamptz, ${change.reason},
          ${actor.userId}::uuid)`;
    } else {
      await tx.$executeRaw`
        UPDATE app.machine_ownership_history SET applied_at = ${now}::timestamptz, updated_at = now(),
          version = version + 1
        WHERE id = ${change.id}::uuid AND applied_at IS NULL AND cancelled_at IS NULL`;
    }
    const auditActor = {
      tenantId: actor.tenantId,
      kind: actor.userId === null ? ('system' as const) : ('user' as const),
      ...(actor.userId !== null && { userId: actor.userId }),
      ...(actor.requestId !== undefined && { requestId: actor.requestId }),
    };
    await this.audit.record(tx, auditActor, {
      action: change.kind === 'owner' ? 'machine.transfer' : 'machine.operator',
      entityType: 'machine',
      entityId: m.id,
      reason: change.reason,
      before: {
        customer_id: m.customer_id,
        operator_customer_id: m.operator_customer_id,
        site_id: m.site_id,
        paying_customer_id: m.paying_customer_id,
      },
      after: {
        customer_id: next.customerId,
        operator_customer_id: next.operatorId,
        site_id: next.siteId,
        paying_customer_id: next.payingId,
        ...(change.id !== null && { scheduled_change_id: change.id }),
      },
    });
    if (next.payerReset) {
      // D-026: the payer is no longer owner or operator, so it goes back to the owner.
      const why = 'The paying customer is no longer the owner or the operator (D-026)';
      await tx.$executeRaw`
        INSERT INTO app.machine_ownership_history (tenant_id, machine_id, kind, from_customer_id,
          to_customer_id, effective_at, applied_at, reason, created_by)
        VALUES (${actor.tenantId}::uuid, ${m.id}::uuid, 'paying', ${m.paying_customer_id}::uuid,
          ${next.payingId}::uuid, ${now}::timestamptz, ${now}::timestamptz, ${why}, ${actor.userId}::uuid)`;
      await this.audit.record(tx, auditActor, {
        action: 'machine.paying_customer',
        entityType: 'machine',
        entityId: m.id,
        reason: why,
        before: { paying_customer_id: m.paying_customer_id },
        after: { paying_customer_id: next.payingId },
      });
    }
    // The new owner's entry (D-051): the previous owner no longer sees the machine at all.
    await writeMachineEvent(
      tx,
      actor,
      { id: m.id, customerId: next.customerId },
      change.kind === 'owner' ? 'machine.transferred' : 'machine.operator_changed',
      change.kind === 'owner'
        ? `Owner changed: ${change.reason}`
        : next.operatorId === null
          ? `Operator removed: ${change.reason}`
          : `Operator changed: ${change.reason}`,
    );
  }

  /** Cancels a due change the machine no longer fits; it can never apply (owner's change). */
  async cancelForReview(
    tx: Tx,
    tenantId: string,
    m: MachineState,
    change: WaitingChange,
    why: string,
    now: Date,
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE app.machine_ownership_history SET cancelled_at = ${now}::timestamptz, updated_at = now(),
        version = version + 1
      WHERE id = ${change.id}::uuid AND applied_at IS NULL AND cancelled_at IS NULL`;
    await this.audit.record(
      tx,
      { tenantId, kind: 'system' },
      {
        action: 'machine.transfer_needs_review',
        entityType: 'machine',
        entityId: m.id,
        reason: why,
        before: { change_id: change.id, kind: change.kind, to_customer_id: change.toCustomerId },
        after: { cancelled: true },
      },
    );
    await writeMachineEvent(
      tx,
      { tenantId, userId: null },
      { id: m.id, customerId: m.customer_id },
      'machine.transfer_needs_review',
      `Needs review: ${why}`,
      { type: 'ownership_change', id: change.id },
    );
    await this.clearKept(tx, { tenantId, userId: null }, m.id, [change.id]);
  }

  /**
   * A cancelled transfer leaves nothing behind (owner's M2-7 fix 1): the documents it ticked to
   * stay visible to the new owner go back to not kept, audited. The ticked documents are in the
   * scheduling audit entry (`kept_document_ids`), since the history row has no place for them.
   */
  async clearKept(
    tx: Tx,
    actor: EventActor & { requestId?: string },
    machineId: string,
    changeIds: string[],
  ): Promise<string[]> {
    if (changeIds.length === 0) return [];
    const cleared = await tx.$queryRaw<{ id: string }[]>`
      UPDATE app.attachments SET kept_after_transfer = false, updated_at = now(), version = version + 1
      WHERE machine_id = ${machineId}::uuid AND kept_after_transfer
        AND id::text IN (
          SELECT jsonb_array_elements_text(a.after -> 'kept_document_ids') FROM app.audit_log a
          WHERE a.action = 'machine.transfer_schedule' AND a.entity_id = ${machineId}::uuid
            AND a.after ->> 'change_id' = ANY(${changeIds}::text[]))
      RETURNING id::text AS id`;
    if (cleared.length > 0) {
      await this.audit.record(
        tx,
        {
          tenantId: actor.tenantId,
          kind: actor.userId === null ? 'system' : 'user',
          ...(actor.userId !== null && { userId: actor.userId }),
          ...(actor.requestId !== undefined && { requestId: actor.requestId }),
        },
        {
          action: 'attachment.keep_after_transfer',
          entityType: 'machine',
          entityId: machineId,
          reason: 'The transfer that kept these documents was cancelled',
          after: { cleared: cleared.map((c) => c.id), cancelled_change_ids: changeIds },
        },
      );
    }
    return cleared.map((c) => c.id);
  }

  /** Cancels every waiting change of a machine (retire, replace), with the reason. */
  async cancelWaiting(
    tx: Tx,
    actor: EventActor & { requestId?: string },
    machineId: string,
    reason: string,
  ): Promise<number> {
    const cancelled = await tx.$queryRaw<{ id: string }[]>`
      UPDATE app.machine_ownership_history SET cancelled_at = now(), updated_at = now(),
        version = version + 1
      WHERE machine_id = ${machineId}::uuid AND applied_at IS NULL AND cancelled_at IS NULL
      RETURNING id::text AS id`;
    if (cancelled.length > 0 && actor.userId !== null) {
      await this.audit.record(
        tx,
        {
          tenantId: actor.tenantId,
          userId: actor.userId,
          kind: 'user',
          ...(actor.requestId !== undefined && { requestId: actor.requestId }),
        },
        {
          action: 'machine.transfer_cancel',
          entityType: 'machine',
          entityId: machineId,
          reason,
          after: { cancelled_change_ids: cancelled.map((c) => c.id) },
        },
      );
    }
    await this.clearKept(
      tx,
      actor,
      machineId,
      cancelled.map((c) => c.id),
    );
    return cancelled.length;
  }
}

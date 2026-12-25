import type {
  cancelChangeSchema,
  distributorChangeSchema,
  operatorChangeSchema,
  ownershipChangesQuerySchema,
  payingCustomerSchema,
  replaceSchema,
  retireSchema,
  transferSchema,
} from '@machinecare/shared';
import type { z } from 'zod';
import { machineInScope } from '../../common/access/machine-scope.js';
import { type CallerScope, callerScope, tenantAccess } from '../../common/access/scope.js';
import type { AuditChange, AuditService } from '../../common/audit/audit.service.js';
import type { AuthServiceOptions, RequestAuth } from '../../common/auth/auth.service.js';
import { isUniqueViolation } from '../../common/db/errors.js';
import type { Tx } from '../../common/db/prisma.js';
import { withTenant } from '../../common/db/transactions.js';
import { AppError } from '../../common/errors/app-error.js';
import type { CustomersService } from '../customers/customers.service.js';
import { writeMachineEvent } from './machine-events.js';
import type { Actor, MachinesService } from './machines.service.js';
import { type ChangeRequest, type MachineState, OwnershipRules } from './ownership.rules.js';

// Ownership, operator, paying customer and distributor changes, replace and retire (M2-7,
// FR-MCH-003, FR-MCH-007, D-020, D-026, D-051; the owner's rules 1-8 and answers 1-7). Only
// machines.transfer (tenant admin, service manager) reaches these; distributor users never do.
//
// Every action locks the machine row and checks the version the person saw, so two staff acting
// on one machine at the same moment get one result and one 409. Owner and operator changes take
// effect now or at 00:00 on a later date in the tenant's time zone (the hourly job applies
// those); paying-customer and distributor changes are immediate. Pending, rejected, retired and
// replaced machines are refused. Every action is audited and written to the timeline.

type Body<S extends z.ZodType> = z.infer<S>;

const invalid = (path: string, message: string) =>
  new AppError('VALIDATION_FAILED', message, [{ path, message }]);

function checkVersion(current: number, expected: number, what = 'machine'): void {
  if (current !== expected) {
    throw new AppError('VERSION_CONFLICT', `This ${what} was changed by someone else`, {
      currentVersion: current,
    });
  }
}

const KIND_LABEL = { owner: 'owner', operator: 'operator' } as const;

export class OwnershipService {
  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
    private readonly machines: MachinesService,
    private readonly customers: CustomersService,
    private readonly rules: OwnershipRules,
  ) {}

  private actor(auth: RequestAuth, requestId: string): Actor {
    return { tenantId: tenantAccess(auth).tenantId, userId: auth.userId, requestId };
  }

  private async run<T>(auth: RequestAuth, fn: (tx: Tx, scope: CallerScope) => Promise<T>) {
    try {
      return await withTenant(this.options.app, tenantAccess(auth).tenantId, async (tx) =>
        fn(tx, await callerScope(tx, auth)),
      );
    } catch (error) {
      if (isUniqueViolation(error, 'machine_ownership_history_one_waiting')) {
        throw new AppError(
          'CONFLICT',
          'This machine already has a waiting change of this kind; cancel it first',
        );
      }
      throw error;
    }
  }

  private record(tx: Tx, actor: Actor, change: AuditChange) {
    return this.audit.record(tx, { ...actor, kind: 'user' }, change);
  }

  /** The machine, locked, in the caller's scope, changeable, at the version the person saw. */
  private async target(tx: Tx, scope: CallerScope, id: string, version: number) {
    if (!(await machineInScope(tx, scope, id)))
      throw new AppError('NOT_FOUND', 'Machine not found');
    const m = await this.rules.lockMachine(tx, id);
    if (!m) throw new AppError('NOT_FOUND', 'Machine not found');
    const blocked = OwnershipRules.blocked(m);
    if (blocked) throw new AppError('CONFLICT', blocked);
    checkVersion(m.version, version);
    return m;
  }

  private async bump(tx: Tx, id: string): Promise<void> {
    await tx.$executeRaw`
      UPDATE app.machines SET updated_at = now(), version = version + 1 WHERE id = ${id}::uuid`;
  }

  /** null for now; otherwise 00:00 on the date in the tenant's time zone, which must be later. */
  private async effectiveAt(tx: Tx, date: string | null | undefined): Promise<Date | null> {
    if (!date) return null;
    const rows = await tx.$queryRaw<{ at: Date; later: boolean }[]>`
      SELECT (${date}::date::timestamp AT TIME ZONE t.timezone) AS at,
             (${date}::date::timestamp AT TIME ZONE t.timezone) > now() AS later
      FROM app.tenants t WHERE t.id = app.app_tenant_id()`;
    const row = rows[0];
    if (!row?.later) {
      throw invalid('effectiveDate', 'Choose a date after today, or make the change now');
    }
    return row.at;
  }

  private async tenantToday(tx: Tx): Promise<string> {
    const rows = await tx.$queryRaw<{ today: string }[]>`
      SELECT to_char(now() AT TIME ZONE t.timezone, 'YYYY-MM-DD') AS today
      FROM app.tenants t WHERE t.id = app.app_tenant_id()`;
    return rows[0]?.today ?? new Date().toISOString().slice(0, 10);
  }

  /** Ends the machine's active distributor link; returns the distributor it had. */
  private async endLink(tx: Tx, machineId: string, reason: string): Promise<string | null> {
    const ended = await tx.$queryRaw<{ distributor_id: string }[]>`
      UPDATE app.machine_distributor_links SET valid_to = now(), reason = ${reason},
        updated_at = now(), version = version + 1
      WHERE machine_id = ${machineId}::uuid AND valid_to IS NULL
      RETURNING distributor_id::text AS distributor_id`;
    return ended[0]?.distributor_id ?? null;
  }

  /** Staff choose which documents stay visible to the next owner (kept_after_transfer). */
  private async keepDocuments(tx: Tx, actor: Actor, machineId: string, keep: string[]) {
    const docs = await tx.$queryRaw<{ id: string; kept_after_transfer: boolean }[]>`
      SELECT id::text AS id, kept_after_transfer FROM app.attachments
      WHERE machine_id = ${machineId}::uuid AND removed_at IS NULL`;
    const known = new Set(docs.map((d) => d.id));
    const unknown = keep.find((d) => !known.has(d));
    if (unknown) throw invalid('keepDocumentIds', 'A chosen document is not one of this machine’s');
    const wanted = new Set(keep);
    const changed = docs.filter((d) => d.kept_after_transfer !== wanted.has(d.id));
    for (const d of changed) {
      await tx.$executeRaw`
        UPDATE app.attachments SET kept_after_transfer = ${wanted.has(d.id)}, updated_at = now(),
          version = version + 1
        WHERE id = ${d.id}::uuid`;
    }
    if (changed.length > 0) {
      await this.record(tx, actor, {
        action: 'attachment.keep_after_transfer',
        entityType: 'machine',
        entityId: machineId,
        after: {
          kept: [...wanted],
          not_kept: docs.filter((d) => !wanted.has(d.id)).map((d) => d.id),
        },
      });
    }
  }

  /** Owner or operator change: applied now, or waiting for the job (rule 2). */
  private async change(
    tx: Tx,
    actor: Actor,
    m: MachineState,
    change: ChangeRequest,
    at: Date | null,
    reason: string,
    kept: string[] = [],
  ) {
    const plan = await this.rules.plan(tx, m, change);
    if (!plan.ok) throw invalid(plan.path, plan.why);
    if (at === null) {
      await this.rules.apply(tx, actor, m, { ...change, id: null, reason }, plan.next, new Date());
      return { applied: true, version: m.version + 1 };
    }
    const from = change.kind === 'owner' ? m.customer_id : m.operator_customer_id;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      INSERT INTO app.machine_ownership_history (tenant_id, machine_id, kind, from_customer_id,
        to_customer_id, from_site_id, to_site_id, effective_at, reason, created_by)
      VALUES (${actor.tenantId}::uuid, ${m.id}::uuid, ${change.kind}, ${from}::uuid,
        ${change.toCustomerId}::uuid, ${m.site_customer_id === from ? m.site_id : null}::uuid,
        ${change.toCustomerId === null ? null : change.toSiteId}::uuid, ${at}::timestamptz,
        ${reason}, ${actor.userId}::uuid)
      RETURNING id::text AS id`;
    const changeId = rows[0]?.id ?? '';
    await this.bump(tx, m.id);
    await this.record(tx, actor, {
      action: 'machine.transfer_schedule',
      entityType: 'machine',
      entityId: m.id,
      reason,
      after: {
        change_id: changeId,
        kind: change.kind,
        from_customer_id: from,
        to_customer_id: change.toCustomerId,
        to_site_id: change.toSiteId,
        effective_at: at.toISOString(),
        // Read back if the change is cancelled, to clear what it ticked (fix 1).
        kept_document_ids: kept,
      },
    });
    await writeMachineEvent(
      tx,
      actor,
      { id: m.id, customerId: m.customer_id },
      'machine.transfer_scheduled',
      `${KIND_LABEL[change.kind] === 'owner' ? 'Owner' : 'Operator'} change scheduled: ${reason}`,
      { type: 'ownership_change', id: changeId },
    );
    return { applied: false, changeId, effectiveAt: at, version: m.version + 1 };
  }

  // --- owner, operator, paying customer -------------------------------------------------------

  transfer(auth: RequestAuth, id: string, input: Body<typeof transferSchema>, requestId: string) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const m = await this.target(tx, scope, id, input.version);
      await this.customers.customerInScope(tx, scope, input.toCustomerId);
      const at = await this.effectiveAt(tx, input.effectiveDate);
      // Omitted: the documents stay as they are; the form always sends the full choice.
      if (input.keepDocumentIds !== undefined) {
        await this.keepDocuments(tx, actor, id, input.keepDocumentIds);
      }
      return this.change(
        tx,
        actor,
        m,
        { kind: 'owner', toCustomerId: input.toCustomerId, toSiteId: input.toSiteId ?? null },
        at,
        input.reason,
        input.keepDocumentIds ?? [],
      );
    });
  }

  operator(
    auth: RequestAuth,
    id: string,
    input: Body<typeof operatorChangeSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const m = await this.target(tx, scope, id, input.version);
      if (input.operatorCustomerId !== null) {
        await this.customers.customerInScope(tx, scope, input.operatorCustomerId);
      }
      const at = await this.effectiveAt(tx, input.effectiveDate);
      // A waiting removal cannot record the owner's site it would move to (history stores the
      // site only with its customer), so a later removal never moves the machine.
      if (at !== null && input.operatorCustomerId === null && input.siteId) {
        throw invalid(
          'siteId',
          'A later removal cannot move the machine. Move it to a site of the owner first, or remove the operator now.',
        );
      }
      return this.change(
        tx,
        actor,
        m,
        {
          kind: 'operator',
          toCustomerId: input.operatorCustomerId,
          toSiteId: input.siteId ?? null,
        },
        at,
        input.reason,
      );
    });
  }

  payingCustomer(
    auth: RequestAuth,
    id: string,
    input: Body<typeof payingCustomerSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const m = await this.target(tx, scope, id, input.version);
      const to = input.payingCustomer === 'owner' ? m.customer_id : m.operator_customer_id;
      if (to === null)
        throw invalid('payingCustomer', 'There is no operator to pay. Choose the owner.');
      if (to === m.paying_customer_id) {
        throw new AppError('CONFLICT', 'This customer already pays for the machine');
      }
      await tx.$executeRaw`
        UPDATE app.machines SET paying_customer_id = ${to}::uuid, updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      await tx.$executeRaw`
        INSERT INTO app.machine_ownership_history (tenant_id, machine_id, kind, from_customer_id,
          to_customer_id, effective_at, applied_at, reason, created_by)
        VALUES (${actor.tenantId}::uuid, ${id}::uuid, 'paying', ${m.paying_customer_id}::uuid, ${to}::uuid,
          now(), now(), ${input.reason}, ${actor.userId}::uuid)`;
      await this.record(tx, actor, {
        action: 'machine.paying_customer',
        entityType: 'machine',
        entityId: id,
        reason: input.reason,
        before: { paying_customer_id: m.paying_customer_id },
        after: { paying_customer_id: to },
      });
      await writeMachineEvent(
        tx,
        actor,
        { id, customerId: m.customer_id },
        'machine.payer_changed',
        `Paying customer changed: ${input.reason}`,
      );
      return { version: m.version + 1 };
    });
  }

  // --- distributor (rule 5) -------------------------------------------------------------------

  distributor(
    auth: RequestAuth,
    id: string,
    input: Body<typeof distributorChangeSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const m = await this.target(tx, scope, id, input.version);
      const current = await tx.$queryRaw<{ distributor_id: string }[]>`
        SELECT distributor_id::text AS distributor_id FROM app.machine_distributor_links
        WHERE machine_id = ${id}::uuid AND valid_to IS NULL`;
      const was = current[0]?.distributor_id ?? null;
      if (was === input.distributorId) {
        throw new AppError('CONFLICT', 'This is already the servicing distributor');
      }
      if (input.distributorId !== null) {
        const found = await tx.$queryRaw<{ status: string }[]>`
          SELECT status FROM app.distributors WHERE id = ${input.distributorId}::uuid`;
        if (!found[0]) throw new AppError('NOT_FOUND', 'Distributor not found');
        if (found[0].status !== 'active') {
          throw invalid('distributorId', 'This distributor is inactive');
        }
      }
      // The old link ends at once: the old distributor's next request is 404 (rule 5).
      await this.endLink(tx, id, input.reason);
      if (input.distributorId !== null) {
        await tx.$executeRaw`
          INSERT INTO app.machine_distributor_links (tenant_id, machine_id, distributor_id, reason, created_by)
          VALUES (${actor.tenantId}::uuid, ${id}::uuid, ${input.distributorId}::uuid, ${input.reason},
                  ${actor.userId}::uuid)`;
      }
      await this.bump(tx, id);
      await this.record(tx, actor, {
        action: 'machine.distributor',
        entityType: 'machine',
        entityId: id,
        reason: input.reason,
        before: { servicing_distributor_id: was },
        after: { servicing_distributor_id: input.distributorId },
      });
      await writeMachineEvent(
        tx,
        actor,
        { id, customerId: m.customer_id },
        'machine.distributor_changed',
        `Servicing distributor changed: ${input.reason}`,
      );
      return { version: m.version + 1 };
    });
  }

  // --- replace and retire (rules 6, 7) --------------------------------------------------------

  /** Ends the link, cancels waiting changes and revokes the QR token of a machine leaving service. */
  private async leaveService(tx: Tx, actor: Actor, id: string, reason: string) {
    await this.endLink(tx, id, reason);
    await this.rules.cancelWaiting(tx, actor, id, reason);
    // Writes machine_qr_tokens and qr_lookup together (D-077 correction 4).
    await tx.$executeRaw`SELECT app.qr_remove(${id}::uuid, ${reason})`;
  }

  replace(auth: RequestAuth, id: string, input: Body<typeof replaceSchema>, requestId: string) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      if (input.machine.id === id) throw invalid('machine.id', 'A machine cannot replace itself');
      const m = await this.target(tx, scope, id, input.version);
      const exists = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM app.machines WHERE id = ${input.machine.id}::uuid`;
      if (exists[0]) {
        throw new AppError(
          'CONFLICT',
          'A replacement is always a new machine; this one already exists',
        );
      }
      // Staff create it, so it is approved (answer 3).
      await this.machines.insertMachine(tx, scope, actor, input.machine);
      await tx.$executeRaw`
        UPDATE app.machines SET lifecycle_status = 'replaced', replaced_by_machine_id = ${input.machine.id}::uuid,
          updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      await this.leaveService(tx, actor, id, input.reason);
      await this.record(tx, actor, {
        action: 'machine.replace',
        entityType: 'machine',
        entityId: id,
        reason: input.reason,
        before: { lifecycle_status: m.lifecycle_status },
        after: { lifecycle_status: 'replaced', replaced_by_machine_id: input.machine.id },
      });
      await writeMachineEvent(
        tx,
        actor,
        { id, customerId: m.customer_id },
        'machine.replaced',
        `Replaced by a new machine: ${input.reason}`,
        { type: 'machine', id: input.machine.id },
      );
      await writeMachineEvent(
        tx,
        actor,
        { id: input.machine.id, customerId: input.machine.customerId },
        'machine.replaces',
        `Replaces an earlier machine: ${input.reason}`,
        { type: 'machine', id },
      );
      return { id: input.machine.id, replaced: id };
    });
  }

  retire(auth: RequestAuth, id: string, input: Body<typeof retireSchema>, requestId: string) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const m = await this.target(tx, scope, id, input.version);
      if (input.retirementDate > (await this.tenantToday(tx))) {
        throw invalid('retirementDate', 'The retirement date cannot be in the future');
      }
      await tx.$executeRaw`
        UPDATE app.machines SET lifecycle_status = 'retired', retirement_date = ${input.retirementDate}::date,
          updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      await this.leaveService(tx, actor, id, input.reason);
      await this.record(tx, actor, {
        action: 'machine.retire',
        entityType: 'machine',
        entityId: id,
        reason: input.reason,
        before: { lifecycle_status: m.lifecycle_status },
        after: { lifecycle_status: 'retired', retirement_date: input.retirementDate },
      });
      await writeMachineEvent(
        tx,
        actor,
        { id, customerId: m.customer_id },
        'machine.retired',
        `Retired: ${input.reason}`,
      );
      return { version: m.version + 1 };
    });
  }

  // --- waiting changes ------------------------------------------------------------------------

  cancel(
    auth: RequestAuth,
    changeId: string,
    input: Body<typeof cancelChangeSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const rows = await tx.$queryRaw<
        {
          machine_id: string;
          applied_at: Date | null;
          cancelled_at: Date | null;
          version: number;
        }[]
      >`SELECT machine_id::text AS machine_id, applied_at, cancelled_at, version
        FROM app.machine_ownership_history WHERE id = ${changeId}::uuid`;
      const row = rows[0];
      if (!row || !(await machineInScope(tx, scope, row.machine_id))) {
        throw new AppError('NOT_FOUND', 'Change not found');
      }
      const m = await this.rules.lockMachine(tx, row.machine_id);
      const locked = await tx.$queryRaw<
        { applied_at: Date | null; cancelled_at: Date | null; version: number }[]
      >`SELECT applied_at, cancelled_at, version FROM app.machine_ownership_history
        WHERE id = ${changeId}::uuid FOR UPDATE`;
      const current = locked[0];
      if (!m || !current) throw new AppError('NOT_FOUND', 'Change not found');
      if (current.applied_at !== null || current.cancelled_at !== null) {
        throw new AppError('CONFLICT', 'This change is no longer waiting');
      }
      checkVersion(current.version, input.version, 'change');
      await tx.$executeRaw`
        UPDATE app.machine_ownership_history SET cancelled_at = now(), updated_at = now(),
          version = version + 1
        WHERE id = ${changeId}::uuid`;
      await this.record(tx, actor, {
        action: 'machine.transfer_cancel',
        entityType: 'machine',
        entityId: m.id,
        reason: input.reason,
        after: { cancelled_change_ids: [changeId] },
      });
      await writeMachineEvent(
        tx,
        actor,
        { id: m.id, customerId: m.customer_id },
        'machine.transfer_cancelled',
        `Waiting change cancelled: ${input.reason}`,
        { type: 'ownership_change', id: changeId },
      );
      await this.rules.clearKept(tx, actor, m.id, [changeId]);
      return { id: changeId, cancelled: true };
    });
  }

  /** The machine's ownership history and waiting changes, newest first, with names. */
  history(auth: RequestAuth, machineId: string) {
    return this.run(auth, async (tx, scope) => {
      if (!(await machineInScope(tx, scope, machineId))) {
        throw new AppError('NOT_FOUND', 'Machine not found');
      }
      const rows = await tx.$queryRaw<ChangeRow[]>`
        SELECT h.id::text AS id, h.machine_id::text AS machine_id, h.kind,
               h.from_customer_id::text AS from_customer_id, h.to_customer_id::text AS to_customer_id,
               h.to_site_id::text AS to_site_id, h.effective_at, h.applied_at, h.cancelled_at,
               h.reason, h.created_at, h.version, NULL::text AS serial,
               (SELECT e.summary FROM app.machine_activity_events e
                WHERE e.ref_id = h.id AND e.kind = 'machine.transfer_needs_review' LIMIT 1) AS review
        FROM app.machine_ownership_history h WHERE h.machine_id = ${machineId}::uuid
        ORDER BY h.created_at DESC, h.id`;
      return this.describe(tx, rows);
    });
  }

  /** Waiting changes, or those the job cancelled for review, across the tenant. */
  list(auth: RequestAuth, query: Body<typeof ownershipChangesQuerySchema>) {
    return this.run(auth, async (tx, scope) => {
      const all = scope.distributorId === null;
      const rows = await tx.$queryRaw<(ChangeRow & { total: number })[]>`
        SELECT h.id::text AS id, h.machine_id::text AS machine_id, h.kind,
               h.from_customer_id::text AS from_customer_id, h.to_customer_id::text AS to_customer_id,
               h.to_site_id::text AS to_site_id, h.effective_at, h.applied_at, h.cancelled_at,
               h.reason, h.created_at, h.version, coalesce(m.serial_raw, '') AS serial, e.summary AS review,
               count(*) OVER ()::int AS total
        FROM app.machine_ownership_history h
        JOIN app.machines m ON m.id = h.machine_id
        LEFT JOIN app.machine_activity_events e
          ON e.ref_id = h.id AND e.kind = 'machine.transfer_needs_review'
        WHERE ${all}::boolean
          AND (CASE WHEN ${query.status} = 'waiting'
                    THEN h.applied_at IS NULL AND h.cancelled_at IS NULL
                    ELSE h.cancelled_at IS NOT NULL AND e.id IS NOT NULL END)
        ORDER BY h.effective_at DESC, h.id
        LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`;
      return {
        items: await this.describe(tx, rows),
        total: rows[0]?.total ?? 0,
        page: query.page,
        pageSize: query.pageSize,
      };
    });
  }

  private async describe(tx: Tx, rows: ChangeRow[]) {
    const names = await this.customers.names(
      tx,
      [
        ...new Set(
          rows
            .flatMap((r) => [r.from_customer_id, r.to_customer_id])
            .filter((c): c is string => !!c),
        ),
      ],
      [...new Set(rows.map((r) => r.to_site_id).filter((s): s is string => !!s))],
    );
    const name = (c: string | null) => (c === null ? null : (names.customers.get(c) ?? ''));
    return rows.map((r) => ({
      id: r.id,
      machineId: r.machine_id,
      serial: r.serial,
      kind: r.kind,
      from: name(r.from_customer_id),
      to: name(r.to_customer_id),
      toSite: r.to_site_id === null ? null : (names.sites.get(r.to_site_id) ?? ''),
      effectiveAt: r.effective_at,
      status:
        r.applied_at !== null
          ? 'applied'
          : r.cancelled_at === null
            ? 'waiting'
            : r.review !== null
              ? 'needs_review'
              : 'cancelled',
      review: r.review,
      reason: r.reason,
      createdAt: r.created_at,
      version: r.version,
    }));
  }
}

interface ChangeRow {
  id: string;
  machine_id: string;
  kind: 'owner' | 'operator' | 'paying';
  from_customer_id: string | null;
  to_customer_id: string | null;
  to_site_id: string | null;
  effective_at: Date;
  applied_at: Date | null;
  cancelled_at: Date | null;
  reason: string;
  created_at: Date;
  version: number;
  serial: string | null;
  review: string | null;
}

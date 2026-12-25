import type {
  NewReading,
  TimelineQuery,
  readingReviewSchema,
  readingsQuerySchema,
  readingsToReviewQuerySchema,
} from '@machinecare/shared';
import type { z } from 'zod';
import { machineInScope, machineReach } from '../../common/access/machine-scope.js';
import { ENGINEER_ROLE } from '../../common/access/permissions.js';
import { type CallerScope, callerScope, tenantAccess } from '../../common/access/scope.js';
import type { AuditChange, AuditService } from '../../common/audit/audit.service.js';
import type {
  AuthService,
  AuthServiceOptions,
  RequestAuth,
} from '../../common/auth/auth.service.js';
import type { Tx } from '../../common/db/prisma.js';
import { withTenant } from '../../common/db/transactions.js';
import { AppError } from '../../common/errors/app-error.js';
import type { CatalogueService } from '../catalogue/catalogue.service.js';
import { writeMachineEvent } from './machine-events.js';
import type { Actor } from './machines.service.js';

// Readings and the machine timeline (M2-8, FR-MCH-006 V1 part, FR-MNT-001 hours source,
// FR-SRV-008 history part; the owner's rules 1-6).
//
//  - A reading is recorded on an approved machine in the caller's machine scope (engineers have
//    none until M3, so in M2 staff record readings). Its unit must be its parameter's unit, the
//    parameter must apply to the machine's model, and it may be at most 5 minutes in the future
//    (also a CHECK in the table).
//  - For a parameter marked increasing (operating hours, counters), readings are compared by
//    observed time, not entry time: a value lower than the accepted reading before it, or higher
//    than the accepted reading after it, waits for review. Only accepted readings are used.
//    Recording takes the machine row lock, so two readings at once are compared one after the
//    other.
//  - The tenant admin or a service manager accepts a waiting reading, or rejects it with a
//    reason; never their own; with the version check.
//  - Every reading and review is audited and written to the timeline. The timeline is newest
//    first, paged, filtered by kind and by dates in the tenant's time zone; entries are never
//    edited (the table grants only the customer flags).

type Body<S extends z.ZodType> = z.infer<S>;

const invalid = (path: string, message: string) =>
  new AppError('VALIDATION_FAILED', message, [{ path, message }]);

/** Up to 3 decimals, without trailing zeros: 1250.5 h, not 1250.500 h. */
const shown = (value: number) => String(Number(value.toFixed(3)));

interface ReadingRow {
  id: string;
  machine_id: string;
  parameter_id: string;
  value: number;
  unit: string;
  source_type: string;
  observed_at: Date;
  recorded_at: Date;
  recorded_by: string | null;
  status: 'accepted' | 'pending_review' | 'rejected';
  review_note: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  version: number;
}

export class ReadingsService {
  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
    private readonly catalogue: CatalogueService,
    private readonly auth: AuthService,
  ) {}

  private actor(auth: RequestAuth, requestId: string): Actor {
    return { tenantId: tenantAccess(auth).tenantId, userId: auth.userId, requestId };
  }

  private run<T>(auth: RequestAuth, fn: (tx: Tx, scope: CallerScope) => Promise<T>) {
    return withTenant(this.options.app, tenantAccess(auth).tenantId, async (tx) =>
      fn(tx, await callerScope(tx, auth)),
    );
  }

  private record(tx: Tx, actor: Actor, change: AuditChange) {
    return this.audit.record(tx, { ...actor, kind: 'user' }, change);
  }

  /** The machine, locked, in scope, approved and in service; otherwise 404 or 409. */
  private async machineForReading(tx: Tx, scope: CallerScope, id: string) {
    if (!(await machineInScope(tx, scope, id)))
      throw new AppError('NOT_FOUND', 'Machine not found');
    const rows = await tx.$queryRaw<
      { model_id: string; customer_id: string; approval_status: string; lifecycle_status: string }[]
    >`SELECT model_id::text AS model_id, customer_id::text AS customer_id, approval_status, lifecycle_status
      FROM app.machines WHERE id = ${id}::uuid FOR UPDATE`;
    const m = rows[0];
    if (!m) throw new AppError('NOT_FOUND', 'Machine not found');
    if (m.approval_status !== 'approved') {
      throw new AppError('CONFLICT', 'Readings start once the machine is approved');
    }
    if (m.lifecycle_status === 'retired' || m.lifecycle_status === 'replaced') {
      throw new AppError('CONFLICT', `This machine is ${m.lifecycle_status} and takes no readings`);
    }
    return m;
  }

  /** The tenant's time zone: lists give it, so screens show times in it (rule 5). */
  private async timeZone(tx: Tx): Promise<string> {
    const rows = await tx.$queryRaw<{ timezone: string }[]>`
      SELECT timezone FROM app.tenants WHERE id = app.app_tenant_id()`;
    return rows[0]?.timezone ?? 'Asia/Kolkata';
  }

  // --- recording (rules 1, 2, 4, 6) -----------------------------------------------------------

  recordReading(auth: RequestAuth, machineId: string, input: NewReading, requestId: string) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const m = await this.machineForReading(tx, scope, machineId);
      const existing = await tx.$queryRaw<{ machine_id: string; status: string }[]>`
        SELECT machine_id::text AS machine_id, status FROM app.machine_readings WHERE id = ${input.id}::uuid`;
      if (existing[0]) {
        if (existing[0].machine_id !== machineId) {
          throw new AppError('CONFLICT', 'Another reading already has this ID; reload the form');
        }
        return { id: input.id, created: false, status: existing[0].status };
      }
      const parameter = await this.catalogue.parameterForReading(tx, input.parameterId);
      if (parameter.modelId !== null && parameter.modelId !== m.model_id) {
        throw invalid('parameterId', 'This reading is not measured on this model');
      }
      if (!parameter.active) throw invalid('parameterId', 'This reading is no longer recorded');
      if (input.unit !== parameter.unit) {
        throw invalid('unit', `${parameter.name} is recorded in ${parameter.unit}`);
      }
      const future = await tx.$queryRaw<{ ahead: boolean }[]>`
        SELECT ${input.observedAt}::timestamptz > now() + interval '5 minutes' AS ahead`;
      if (future[0]?.ahead) {
        throw invalid('observedAt', 'A reading cannot be more than 5 minutes in the future');
      }
      // Rule 2: by observed time, against accepted readings only.
      let status: 'accepted' | 'pending_review' = 'accepted';
      let why = '';
      if (parameter.increasing) {
        const around = await tx.$queryRaw<{ before: number | null; after: number | null }[]>`
          SELECT
            (SELECT value::float8 FROM app.machine_readings
             WHERE machine_id = ${machineId}::uuid AND parameter_id = ${input.parameterId}::uuid
               AND status = 'accepted' AND observed_at <= ${input.observedAt}::timestamptz
             ORDER BY observed_at DESC, recorded_at DESC LIMIT 1) AS before,
            (SELECT value::float8 FROM app.machine_readings
             WHERE machine_id = ${machineId}::uuid AND parameter_id = ${input.parameterId}::uuid
               AND status = 'accepted' AND observed_at > ${input.observedAt}::timestamptz
             ORDER BY observed_at, recorded_at LIMIT 1) AS after`;
        const { before, after } = around[0] ?? { before: null, after: null };
        if (before !== null && input.value < before) {
          status = 'pending_review';
          why = `lower than the earlier reading of ${shown(before)} ${parameter.unit}`;
        } else if (after !== null && input.value > after) {
          status = 'pending_review';
          why = `higher than the later reading of ${shown(after)} ${parameter.unit}`;
        }
      }
      const source =
        scope.roles.length > 0 && scope.roles.every((r) => r === ENGINEER_ROLE)
          ? 'engineer'
          : 'manual';
      await tx.$executeRaw`
        INSERT INTO app.machine_readings (id, tenant_id, machine_id, parameter_id, value, unit, source_type,
                                          observed_at, recorded_by, status, created_by)
        VALUES (${input.id}::uuid, ${actor.tenantId}::uuid, ${machineId}::uuid, ${input.parameterId}::uuid,
                ${input.value.toFixed(3)}::numeric, ${input.unit}, ${source}, ${input.observedAt}::timestamptz,
                ${actor.userId}::uuid, ${status}, ${actor.userId}::uuid)`;
      await this.record(tx, actor, {
        action: 'machine_reading.create',
        entityType: 'machine',
        entityId: machineId,
        after: {
          reading_id: input.id,
          parameter_id: input.parameterId,
          value: input.value,
          unit: input.unit,
          observed_at: input.observedAt,
          status,
        },
      });
      const text = `${parameter.name}: ${shown(input.value)} ${parameter.unit}`;
      await writeMachineEvent(
        tx,
        actor,
        { id: machineId, customerId: m.customer_id },
        'reading.recorded',
        status === 'accepted' ? `${text} recorded` : `${text} waits for review: ${why}`,
        { type: 'reading', id: input.id },
      );
      return { id: input.id, created: true, status };
    });
  }

  // --- review (rules 3, 6) --------------------------------------------------------------------

  review(
    auth: RequestAuth,
    id: string,
    input: Body<typeof readingReviewSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const found = await tx.$queryRaw<{ machine_id: string }[]>`
        SELECT machine_id::text AS machine_id FROM app.machine_readings WHERE id = ${id}::uuid`;
      const machineId = found[0]?.machine_id;
      if (!machineId || !(await machineInScope(tx, scope, machineId))) {
        throw new AppError('NOT_FOUND', 'Reading not found');
      }
      const machine = await tx.$queryRaw<{ customer_id: string }[]>`
        SELECT customer_id::text AS customer_id FROM app.machines WHERE id = ${machineId}::uuid FOR UPDATE`;
      const rows = await tx.$queryRaw<ReadingRow[]>`
        SELECT id::text AS id, parameter_id::text AS parameter_id, value::float8 AS value, unit, status,
               recorded_by::text AS recorded_by, version
        FROM app.machine_readings WHERE id = ${id}::uuid FOR UPDATE`;
      const reading = rows[0];
      if (!reading) throw new AppError('NOT_FOUND', 'Reading not found');
      if (reading.status !== 'pending_review') {
        throw new AppError('CONFLICT', 'This reading is not waiting for review');
      }
      if (reading.recorded_by === actor.userId) {
        throw new AppError('PERMISSION_DENIED', 'Someone else must review a reading you recorded');
      }
      if (reading.version !== input.version) {
        throw new AppError('VERSION_CONFLICT', 'This reading was changed by someone else', {
          currentVersion: reading.version,
        });
      }
      const note = input.status === 'rejected' ? (input.reason ?? null) : input.reason || null;
      await tx.$executeRaw`
        UPDATE app.machine_readings SET status = ${input.status}, review_note = ${note},
          reviewed_by = ${actor.userId}::uuid, reviewed_at = now(), updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      await this.record(tx, actor, {
        action: input.status === 'accepted' ? 'machine_reading.accept' : 'machine_reading.reject',
        entityType: 'machine',
        entityId: machineId,
        ...(note !== null && { reason: note }),
        before: { reading_id: id, status: 'pending_review' },
        after: { reading_id: id, status: input.status },
      });
      const parameter = (await this.catalogue.parameterNames(tx, [reading.parameter_id])).get(
        reading.parameter_id,
      );
      const text = `${parameter?.name ?? 'Reading'}: ${shown(reading.value)} ${reading.unit}`;
      await writeMachineEvent(
        tx,
        actor,
        { id: machineId, customerId: machine[0]?.customer_id ?? '' },
        input.status === 'accepted' ? 'reading.accepted' : 'reading.rejected',
        input.status === 'accepted' ? `${text} accepted after review` : `${text} rejected: ${note}`,
        { type: 'reading', id },
      );
      return { id, version: reading.version + 1, status: input.status };
    });
  }

  // --- lists ----------------------------------------------------------------------------------

  private async describe(
    tx: Tx,
    rows: (ReadingRow & { serial?: string | null })[],
    userId: string,
  ) {
    const parameters = await this.catalogue.parameterNames(tx, [
      ...new Set(rows.map((r) => r.parameter_id)),
    ]);
    const names = await this.auth.displayNames(
      rows.flatMap((r) => [r.recorded_by, r.reviewed_by]).filter((u): u is string => u !== null),
    );
    return rows.map((r) => ({
      id: r.id,
      machineId: r.machine_id,
      serial: r.serial ?? null,
      parameterId: r.parameter_id,
      parameter: parameters.get(r.parameter_id)?.name ?? '',
      value: Number(r.value),
      unit: r.unit,
      observedAt: r.observed_at,
      recordedAt: r.recorded_at,
      recordedBy: r.recorded_by === null ? null : (names.get(r.recorded_by) ?? ''),
      /** The reviewer is never the person who recorded it (rule 3). */
      recordedByMe: r.recorded_by === userId,
      status: r.status,
      reviewNote: r.review_note,
      reviewedBy: r.reviewed_by === null ? null : (names.get(r.reviewed_by) ?? ''),
      reviewedAt: r.reviewed_at,
      version: r.version,
    }));
  }

  /** A machine's readings, newest observed first. */
  list(auth: RequestAuth, machineId: string, query: Body<typeof readingsQuerySchema>) {
    return this.run(auth, async (tx, scope) => {
      if (!(await machineInScope(tx, scope, machineId))) {
        throw new AppError('NOT_FOUND', 'Machine not found');
      }
      const rows = await tx.$queryRaw<(ReadingRow & { total: number })[]>`
        SELECT id::text AS id, machine_id::text AS machine_id, parameter_id::text AS parameter_id,
               value::float8 AS value, unit, source_type, observed_at, recorded_at,
               recorded_by::text AS recorded_by, status, review_note, reviewed_by::text AS reviewed_by,
               reviewed_at, version, count(*) OVER ()::int AS total
        FROM app.machine_readings
        WHERE machine_id = ${machineId}::uuid
          AND (${query.parameterId ?? null}::uuid IS NULL OR parameter_id = ${query.parameterId ?? null}::uuid)
          AND (${query.status ?? null}::text IS NULL OR status = ${query.status ?? null})
        ORDER BY observed_at DESC, recorded_at DESC, id
        LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`;
      const items = await this.describe(tx, rows, auth.userId);
      return {
        items,
        total: rows[0]?.total ?? 0,
        page: query.page,
        pageSize: query.pageSize,
        timeZone: await this.timeZone(tx),
      };
    });
  }

  /** Readings waiting for review across the caller's machines (rule 3). */
  toReview(auth: RequestAuth, query: Body<typeof readingsToReviewQuerySchema>) {
    return this.run(auth, async (tx, scope) => {
      const reach = machineReach(scope);
      const rows = await tx.$queryRaw<(ReadingRow & { serial: string | null; total: number })[]>`
        SELECT r.id::text AS id, r.machine_id::text AS machine_id, r.parameter_id::text AS parameter_id,
               r.value::float8 AS value, r.unit, r.source_type, r.observed_at, r.recorded_at,
               r.recorded_by::text AS recorded_by, r.status, r.review_note, r.reviewed_by::text AS reviewed_by,
               r.reviewed_at, r.version, m.serial_raw AS serial, count(*) OVER ()::int AS total
        FROM app.machine_readings r JOIN app.machines m ON m.id = r.machine_id
        WHERE r.status = 'pending_review'
          AND (${reach.all}::boolean
               OR EXISTS (SELECT 1 FROM app.machine_distributor_links l
                          WHERE l.machine_id = m.id AND l.valid_to IS NULL
                            AND l.distributor_id = ${reach.distributorId}::uuid))
        ORDER BY r.recorded_at, r.id
        LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`;
      const items = await this.describe(tx, rows, auth.userId);
      return {
        items,
        total: rows[0]?.total ?? 0,
        page: query.page,
        pageSize: query.pageSize,
        timeZone: await this.timeZone(tx),
      };
    });
  }

  // --- timeline (rule 5) ----------------------------------------------------------------------

  timeline(auth: RequestAuth, machineId: string, query: TimelineQuery) {
    return this.run(auth, async (tx, scope) => {
      if (!(await machineInScope(tx, scope, machineId))) {
        throw new AppError('NOT_FOUND', 'Machine not found');
      }
      const timeZone = await this.timeZone(tx);
      const kind = query.kind ?? null;
      const from = query.from ?? null;
      const to = query.to ?? null;
      const rows = await tx.$queryRaw<
        {
          id: string;
          kind: string;
          summary: string;
          observed_at: Date;
          recorded_at: Date;
          actor_user_id: string | null;
          actor_kind: string;
          source_type: string;
          total: number;
        }[]
      >`
        SELECT id::text AS id, kind, summary, observed_at, recorded_at,
               actor_user_id::text AS actor_user_id, actor_kind, source_type, count(*) OVER ()::int AS total
        FROM app.machine_activity_events
        WHERE machine_id = ${machineId}::uuid
          AND (${kind}::text IS NULL OR kind = ${kind})
          AND (${from}::date IS NULL OR observed_at >= (${from}::date::timestamp AT TIME ZONE ${timeZone}))
          AND (${to}::date IS NULL OR observed_at < ((${to}::date + 1)::timestamp AT TIME ZONE ${timeZone}))
        ORDER BY observed_at DESC, recorded_at DESC, id DESC
        LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`;
      const kinds = await tx.$queryRaw<{ kind: string }[]>`
        SELECT DISTINCT kind FROM app.machine_activity_events WHERE machine_id = ${machineId}::uuid
        ORDER BY kind`;
      const names = await this.auth.displayNames(
        rows.map((r) => r.actor_user_id).filter((u): u is string => u !== null),
      );
      return {
        items: rows.map((r) => ({
          id: r.id,
          kind: r.kind,
          summary: r.summary,
          observedAt: r.observed_at,
          recordedAt: r.recorded_at,
          actor:
            r.actor_kind === 'system' ? 'MachineCare' : (names.get(r.actor_user_id ?? '') ?? ''),
          actorKind: r.actor_kind,
          sourceType: r.source_type,
        })),
        total: rows[0]?.total ?? 0,
        page: query.page,
        pageSize: query.pageSize,
        timeZone,
        kinds: kinds.map((k) => k.kind),
      };
    });
  }
}

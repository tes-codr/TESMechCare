import { z } from 'zod';
import type {
  AuthService,
  AuthServiceOptions,
  RequestAuth,
} from '../../common/auth/auth.service.js';
import type { Tx } from '../../common/db/prisma.js';
import { withPlatformAdmin, withTenant } from '../../common/db/transactions.js';
import { AppError } from '../../common/errors/app-error.js';
import { redact } from '../../common/redact.js';

// Audit lists (M1-12, FR-PLT-005, BRD 15, D-040). Rules, numbered as in the M1-12 instructions:
// 13 a tenant admin sees only their own tenant's entries (mc_app under row-level security),
//    with filters for date, person and action, and paging; nothing edits, deletes or exports;
// 14 people's names, not IDs; times are given with the time zone to show them in;
// 15 a TES admin sees the platform audit (rows with no tenant, or written by a TES admin), and
//    reads a tenant's audit only through platform_read_tenant_audit, with a reason; that
//    function records the read in the tenant's own audit first, also when nothing is found;
// 16 no list shows a password, token, hash or encrypted value: before and after are redacted
//    when written, and again here; the request ID and other internals are not returned.

const day = z.iso.date();
export const auditQuerySchema = z
  .object({
    from: day.optional(),
    to: day.optional(),
    actor: z.uuid().optional(),
    action: z
      .string()
      .regex(/^[a-z][a-z0-9_.]*$/)
      .max(100)
      .optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(50),
  })
  .strict();
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export const tenantAuditReadSchema = z
  .object({ reason: z.string().trim().min(3, 'Give a reason').max(500) })
  .extend(auditQuerySchema.shape)
  .strict();

interface AuditRow {
  id: string;
  at: Date;
  tenant_id: string | null;
  actor_user_id: string | null;
  actor_kind: string;
  action: string;
  entity_type: string | null;
  entity_id: string | null;
  reason: string | null;
  before: unknown;
  after: unknown;
}

export interface AuditEntry {
  id: string;
  at: Date;
  actor: { id: string | null; name: string };
  action: string;
  entity: { type: string; name: string | null } | null;
  reason: string | null;
  before: unknown;
  after: unknown;
  tenant?: { id: string; name: string } | null;
}

export interface AuditPage {
  items: AuditEntry[];
  total: number;
  page: number;
  pageSize: number;
  /** The time zone to show times in: the tenant's, or the platform's for the platform list. */
  timeZone: string;
  /** People who appear in this audit, for the person filter. */
  actors: { id: string; name: string }[];
  actions: string[];
}

const PLATFORM_TIME_ZONE = 'Asia/Kolkata';
/** The most entries platform_read_tenant_audit returns; date parameters come in M3. */
const READ_LIMIT = 1000;

/** Who did it, in words, when the person's name is not known to this list. */
function actorWord(kind: string): string {
  return kind === 'platform_admin'
    ? 'TES admin'
    : kind === 'system'
      ? 'MachineCare'
      : 'Former member';
}

/**
 * The days the person picked, as whole days in the list's time zone (the tenant's, or the
 * platform's): from the start of `from` to the end of `to`. PostgreSQL does the time-zone
 * arithmetic, so summer-time changes are right too.
 */
async function dayBounds(
  tx: Tx,
  query: AuditQuery,
  timeZone: string,
): Promise<{ from: Date | null; to: Date | null }> {
  if (!query.from && !query.to) return { from: null, to: null };
  const rows = await tx.$queryRaw<{ from: Date | null; to: Date | null }[]>`
    SELECT (${query.from ?? null}::date::timestamp AT TIME ZONE ${timeZone}) AS "from",
           ((${query.to ?? null}::date + 1)::timestamp AT TIME ZONE ${timeZone}) AS "to"`;
  return { from: rows[0]?.from ?? null, to: rows[0]?.to ?? null };
}

/** A distributor ID in before/after becomes the distributor's name (rule 14: names, not IDs). */
function named(value: unknown, names: Map<string, string>): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const { distributor_id: id, ...rest } = value as Record<string, unknown>;
  if (id === undefined) return value;
  return {
    ...rest,
    distributor: typeof id === 'string' ? (names.get(id) ?? 'Another distributor') : null,
  };
}

function entry(
  row: AuditRow,
  actorName: string | undefined,
  entityName: string | null,
  names: Map<string, string> = new Map(),
): AuditEntry {
  return {
    id: row.id,
    at: row.at,
    actor: { id: row.actor_user_id, name: actorName ?? actorWord(row.actor_kind) },
    action: row.action,
    entity: row.entity_type ? { type: row.entity_type, name: entityName } : null,
    reason: row.reason,
    before: named(redact(row.before ?? null), names),
    after: named(redact(row.after ?? null), names),
  };
}

export class AuditListService {
  constructor(
    private readonly options: AuthServiceOptions,
    private readonly auth: AuthService,
  ) {}

  /** Rule 13: the tenant admin's own tenant only. */
  tenantList(request: RequestAuth, query: AuditQuery): Promise<AuditPage> {
    if (request.access?.kind !== 'tenant') {
      throw new AppError('TENANT_NOT_CHOSEN', 'Choose an organisation first');
    }
    const tenantId = request.access.tenantId;
    return withTenant(this.options.app, tenantId, async (tx) => {
      const zone = await tx.$queryRaw<{ timezone: string }[]>`
        SELECT timezone FROM app.tenants WHERE id = ${tenantId}::uuid`;
      const timeZone = zone[0]?.timezone ?? PLATFORM_TIME_ZONE;
      const { from, to } = await dayBounds(tx, query, timeZone);
      const rows = await tx.$queryRaw<(AuditRow & { actor_name: string | null; total: number })[]>`
        SELECT a.id::text AS id, a.at, a.tenant_id::text AS tenant_id,
               a.actor_user_id::text AS actor_user_id, a.actor_kind, a.action, a.entity_type,
               a.entity_id::text AS entity_id, a.reason, a.before, a.after,
               (SELECT m.display_name FROM app.memberships m WHERE m.user_id = a.actor_user_id
                LIMIT 1) AS actor_name,
               count(*) OVER ()::int AS total
        FROM app.audit_log a
        WHERE (${from}::timestamptz IS NULL OR a.at >= ${from}::timestamptz)
          AND (${to}::timestamptz IS NULL OR a.at < ${to}::timestamptz)
          AND (${query.actor ?? null}::uuid IS NULL OR a.actor_user_id = ${query.actor ?? null}::uuid)
          AND (${query.action ?? null}::text IS NULL OR a.action = ${query.action ?? null})
        ORDER BY a.at DESC, a.id
        LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`;
      const names = await entityNames(tx, rows);
      const actors = await tx.$queryRaw<{ id: string; name: string }[]>`
        SELECT DISTINCT a.actor_user_id::text AS id, m.display_name AS name
        FROM app.audit_log a JOIN app.memberships m ON m.user_id = a.actor_user_id
        WHERE a.actor_user_id IS NOT NULL ORDER BY name`;
      const actions = await tx.$queryRaw<{ action: string }[]>`
        SELECT DISTINCT action FROM app.audit_log ORDER BY action`;
      return {
        items: rows.map((r) =>
          entry(r, r.actor_name ?? undefined, names.get(r.entity_id ?? '') ?? null, names),
        ),
        total: rows[0]?.total ?? 0,
        page: query.page,
        pageSize: query.pageSize,
        timeZone,
        actors,
        actions: actions.map((a) => a.action),
      };
    });
  }

  /** Rule 15: the platform audit: entries with no tenant, or written by a TES admin. */
  async platformList(adminId: string, query: AuditQuery): Promise<AuditPage> {
    const result = await withPlatformAdmin(this.options.platform, adminId, async (tx) => {
      const { from, to } = await dayBounds(tx, query, PLATFORM_TIME_ZONE);
      const rows = await tx.$queryRaw<(AuditRow & { tenant_name: string | null; total: number })[]>`
        SELECT a.id::text AS id, a.at, a.tenant_id::text AS tenant_id,
               a.actor_user_id::text AS actor_user_id, a.actor_kind, a.action, a.entity_type,
               a.entity_id::text AS entity_id, a.reason, a.before, a.after, t.name AS tenant_name,
               count(*) OVER ()::int AS total
        FROM app.audit_log a LEFT JOIN app.tenants t ON t.id = a.tenant_id
        WHERE (${from}::timestamptz IS NULL OR a.at >= ${from}::timestamptz)
          AND (${to}::timestamptz IS NULL OR a.at < ${to}::timestamptz)
          AND (${query.actor ?? null}::uuid IS NULL OR a.actor_user_id = ${query.actor ?? null}::uuid)
          AND (${query.action ?? null}::text IS NULL OR a.action = ${query.action ?? null})
        ORDER BY a.at DESC, a.id
        LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`;
      const actorIds = await tx.$queryRaw<{ id: string }[]>`
        SELECT DISTINCT actor_user_id::text AS id FROM app.audit_log WHERE actor_user_id IS NOT NULL`;
      const actions = await tx.$queryRaw<{ action: string }[]>`
        SELECT DISTINCT action FROM app.audit_log ORDER BY action`;
      return { rows, actorIds: actorIds.map((a) => a.id), actions: actions.map((a) => a.action) };
    });
    const names = await this.auth.displayNames([
      ...result.actorIds,
      ...result.rows.map((r) => r.actor_user_id ?? '').filter(Boolean),
    ]);
    return {
      items: result.rows.map((r) => ({
        ...entry(r, names.get(r.actor_user_id ?? ''), null),
        tenant: r.tenant_id ? { id: r.tenant_id, name: r.tenant_name ?? '' } : null,
      })),
      total: result.rows[0]?.total ?? 0,
      page: query.page,
      pageSize: query.pageSize,
      timeZone: PLATFORM_TIME_ZONE,
      actors: [...names]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      actions: result.actions,
    };
  }

  /**
   * Rule 15: one tenant's audit for a TES admin, with a reason. The function records the read
   * in that tenant's audit before returning anything; it returns at most the latest 1000
   * entries (READ_LIMIT; `truncated` then says so), which are then filtered and paged here.
   */
  async tenantListForPlatform(
    adminId: string,
    tenantId: string,
    reason: string,
    query: AuditQuery,
  ): Promise<AuditPage & { tenant: { id: string; name: string }; truncated: boolean }> {
    const result = await withPlatformAdmin(this.options.platform, adminId, async (tx) => {
      const tenants = await tx.$queryRaw<{ name: string; timezone: string }[]>`
        SELECT name, timezone FROM app.tenants WHERE id = ${tenantId}::uuid`;
      if (!tenants[0]) throw new AppError('NOT_FOUND', 'Tenant not found');
      const rows = await tx.$queryRaw<AuditRow[]>`
        SELECT id::text AS id, at, tenant_id::text AS tenant_id, actor_user_id::text AS actor_user_id,
               actor_kind, action, entity_type, entity_id::text AS entity_id, reason, before, after
        FROM app.platform_read_tenant_audit(${tenantId}::uuid, ${reason}, ${READ_LIMIT})`;
      return { tenant: tenants[0], rows, ...(await dayBounds(tx, query, tenants[0].timezone)) };
    });
    const { from, to } = result;
    const matching = result.rows.filter(
      (r) =>
        (from === null || r.at >= from) &&
        (to === null || r.at < to) &&
        (query.actor === undefined || r.actor_user_id === query.actor) &&
        (query.action === undefined || r.action === query.action),
    );
    const pageRows = matching.slice((query.page - 1) * query.pageSize, query.page * query.pageSize);
    const names = await this.auth.displayNames(
      result.rows.map((r) => r.actor_user_id ?? '').filter(Boolean),
    );
    return {
      tenant: { id: tenantId, name: result.tenant.name },
      // The function returned its maximum, so older entries may exist (the screen says so).
      truncated: result.rows.length >= READ_LIMIT,
      items: pageRows.map((r) => entry(r, names.get(r.actor_user_id ?? ''), null)),
      total: matching.length,
      page: query.page,
      pageSize: query.pageSize,
      timeZone: result.tenant.timezone,
      actors: [...names]
        .map(([id, name]) => ({ id, name }))
        .sort((a, b) => a.name.localeCompare(b.name)),
      actions: [...new Set(result.rows.map((r) => r.action))].sort(),
    };
  }
}

/** Names of the people, distributors, teams, org units and tenant the entries are about. */
async function entityNames(tx: Tx, rows: AuditRow[]): Promise<Map<string, string>> {
  const distributorIds = rows.flatMap((r) =>
    [r.before, r.after].map((v) =>
      v && typeof v === 'object' ? (v as Record<string, unknown>)['distributor_id'] : undefined,
    ),
  );
  const ids = [
    ...new Set(
      [...rows.map((r) => r.entity_id), ...distributorIds].filter(
        (id): id is string => typeof id === 'string' && /^[0-9a-f-]{36}$/i.test(id),
      ),
    ),
  ];
  if (ids.length === 0) return new Map();
  const found = await tx.$queryRaw<{ id: string; name: string }[]>`
    SELECT id::text AS id, display_name AS name FROM app.memberships WHERE id = ANY(${ids}::uuid[])
    UNION ALL SELECT id::text, name FROM app.distributors WHERE id = ANY(${ids}::uuid[])
    UNION ALL SELECT id::text, name FROM app.teams WHERE id = ANY(${ids}::uuid[])
    UNION ALL SELECT id::text, name FROM app.org_units WHERE id = ANY(${ids}::uuid[])
    UNION ALL SELECT id::text, name FROM app.tenants WHERE id = ANY(${ids}::uuid[])`;
  return new Map(found.map((f) => [f.id, f.name]));
}

import { Logger } from '@nestjs/common';
import {
  type CatalogueModule,
  V1_MODULES,
  entitled,
  readCatalogue,
} from '../../common/access/modules.js';
import type { TenantsQuery } from '@machinecare/shared';
import type { AuditService } from '../../common/audit/audit.service.js';
import { queueAuthEmail } from '../../common/auth-email/outbox.js';
import type { AuthServiceOptions } from '../../common/auth/auth.service.js';
import { InvitationSendLimiter } from '../../common/auth/link-limiter.js';
import { newToken } from '../../common/auth/tokens.js';
import { isUniqueViolation } from '../../common/db/errors.js';
import { insertOperatingHoursParameter } from '../../common/db/inserts.js';
import type { Tx } from '../../common/db/prisma.js';
import { withPlatformAdmin } from '../../common/db/transactions.js';
import { normaliseEmail } from '../../common/email.js';
import { AppError } from '../../common/errors/app-error.js';
import type { PlatformSettings } from '@machinecare/shared';
import type { SettingsService, Versioned } from '../../common/settings/settings.service.js';
import type { CreateTenant, FirstAdmin } from '@machinecare/shared';

// TES admin work on tenants (M1-10, FR-PLT-001, FR-PLT-004, D-047, D-060), on the mc_platform
// client. app.user_id is the signed-in TES admin, set inside each transaction only
// (withPlatformAdmin). The TES admin sees tenants, modules, file controls and settings, never a
// tenant's business data: mc_platform cannot read memberships or any business table.
//
// - Creating a tenant is one transaction: tenant, settings, file controls, modules, the
//   first-admin invitation (platform_invite_first_admin), its email and the audit entry. The
//   browser sends the new tenant's ID, so a repeated request finds the tenant and adds nothing.
// - Re-sending or correcting the first admin's invitation uses the same function, at most 5
//   times per tenant per hour. The function raises 40001 if that person accepts meanwhile.
// - Module changes take a per-tenant lock, so two changes at the same moment cannot leave an
//   active module whose dependency is off. Turning a module off only changes its state.

const logger = new Logger('Tenants');

export interface TenantSummary {
  id: string;
  name: string;
  status: string;
  createdAt: Date;
  activeModules: string[];
}

export interface ModuleState extends CatalogueModule {
  state: 'active' | 'inactive';
}

const actor = (userId: string, tenantId: string | null, requestId: string) => ({
  tenantId,
  userId,
  kind: 'platform_admin' as const,
  requestId,
});

/** A tenant's modules: every V1 module of the catalogue, with its state. */
async function moduleStates(tx: Tx, tenantId: string): Promise<ModuleState[]> {
  const catalogue = await readCatalogue(tx);
  const rows = await tx.$queryRaw<{ module_code: string; state: 'active' | 'inactive' }[]>`
    SELECT module_code, state FROM app.tenant_modules WHERE tenant_id = ${tenantId}::uuid`;
  const states = new Map(rows.map((r) => [r.module_code, r.state]));
  return V1_MODULES.map((code) => {
    const entry = catalogue.find((m) => m.code === code);
    return {
      code,
      name: entry?.name ?? code,
      dependsOn: entry?.dependsOn ?? [],
      state: states.get(code) ?? 'inactive',
    };
  });
}

const nameOf = (catalogue: readonly CatalogueModule[], code: string) =>
  catalogue.find((m) => m.code === code)?.name ?? code;

const isSerializationFailure = (error: unknown): boolean =>
  /40001|accepted meanwhile/.test(
    error instanceof Error ? `${error.message} ${JSON.stringify(error)}` : String(error),
  );

export class TenantsService {
  private readonly firstAdminSends: InvitationSendLimiter;

  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {
    this.firstAdminSends = new InvitationSendLimiter(options.redis, options.limiterPrefix);
  }

  /** One page of tenants, by name; search and status filter on the server (M2-7 fix 2). */
  list(adminId: string, query: TenantsQuery) {
    const search = query.search ? `%${query.search.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%` : null;
    const status = query.status ?? null;
    return withPlatformAdmin(this.options.platform, adminId, async (tx) => {
      const rows = await tx.$queryRaw<
        {
          id: string;
          name: string;
          status: string;
          created_at: Date;
          modules: string[];
          total: number;
        }[]
      >`
        SELECT t.id::text AS id, t.name, t.status, t.created_at,
               coalesce(array_agg(m.module_code ORDER BY m.module_code)
                        FILTER (WHERE m.state = 'active'), '{}') AS modules,
               count(*) OVER ()::int AS total
        FROM app.tenants t LEFT JOIN app.tenant_modules m ON m.tenant_id = t.id
        WHERE (${search}::text IS NULL OR t.name ILIKE ${search} OR t.legal_name ILIKE ${search})
          AND (${status}::text IS NULL OR t.status = ${status})
        GROUP BY t.id ORDER BY lower(t.name), t.id
        LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`;
      const items: TenantSummary[] = rows.map((r) => ({
        id: r.id,
        name: r.name,
        status: r.status,
        createdAt: r.created_at,
        activeModules: r.modules,
      }));
      return { items, total: rows[0]?.total ?? 0, page: query.page, pageSize: query.pageSize };
    });
  }

  get(adminId: string, tenantId: string) {
    return withPlatformAdmin(this.options.platform, adminId, async (tx) => {
      const rows = await tx.$queryRaw<
        {
          id: string;
          name: string;
          legal_name: string | null;
          status: string;
          timezone: string;
          currency: string;
          locale: string;
          date_format: string;
          service_phone: string | null;
          created_at: Date;
          version: number;
        }[]
      >`
        SELECT id::text AS id, name, legal_name, status, timezone, trim(currency) AS currency,
               locale, date_format, service_phone, created_at, version
        FROM app.tenants WHERE id = ${tenantId}::uuid`;
      const tenant = rows[0];
      if (!tenant) throw new AppError('NOT_FOUND', 'Tenant not found');
      const controls = await tx.$queryRaw<
        { scan_new_uploads: boolean; clean_only: boolean; customer_file_access: boolean }[]
      >`
        SELECT scan_new_uploads, clean_only, customer_file_access
        FROM app.tenant_file_controls WHERE tenant_id = ${tenantId}::uuid`;
      // Only TES admin entries are readable here (platform_read_platform_rows).
      const invites = await tx.$queryRaw<{ at: Date }[]>`
        SELECT at FROM app.audit_log
        WHERE tenant_id = ${tenantId}::uuid AND actor_kind = 'platform_admin'
          AND action IN ('tenant.first_admin_invited', 'tenant.first_admin_reinvited')
        ORDER BY at DESC LIMIT 1`;
      return {
        id: tenant.id,
        name: tenant.name,
        legalName: tenant.legal_name,
        status: tenant.status,
        timezone: tenant.timezone,
        currency: tenant.currency,
        locale: tenant.locale,
        dateFormat: tenant.date_format,
        servicePhone: tenant.service_phone,
        createdAt: tenant.created_at,
        version: tenant.version,
        modules: await moduleStates(tx, tenantId),
        fileControls: controls[0]
          ? {
              scanNewUploads: controls[0].scan_new_uploads,
              cleanOnly: controls[0].clean_only,
              customerFileAccess: controls[0].customer_file_access,
            }
          : null,
        firstAdminInvitedAt: invites[0]?.at ?? null,
      };
    });
  }

  /** Rule 1. Returns created: false when this tenant ID exists already (a repeated request). */
  async create(
    adminId: string,
    input: CreateTenant,
    requestId: string,
  ): Promise<{ id: string; created: boolean }> {
    const email = normaliseEmail(input.firstAdmin.email);
    const { token, hash } = newToken();
    const result = await withPlatformAdmin(this.options.platform, adminId, async (tx) => {
      const inserted = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO app.tenants (id, name, legal_name, timezone, currency, locale, date_format,
                                 service_phone)
        VALUES (${input.id}::uuid, ${input.name}, ${input.legalName ?? null},
                ${input.timezone ?? 'Asia/Kolkata'}, ${input.currency ?? 'INR'},
                ${input.locale ?? 'en-IN'}, ${input.dateFormat ?? 'DD-MM-YYYY'},
                ${input.servicePhone ?? null})
        ON CONFLICT (id) DO NOTHING
        RETURNING id::text AS id`;
      if (inserted.length === 0) {
        const existing = await tx.$queryRaw<{ name: string }[]>`
          SELECT name FROM app.tenants WHERE id = ${input.id}::uuid`;
        if (existing[0]?.name !== input.name) {
          throw new AppError('CONFLICT', 'Another tenant already has this ID; reload the form');
        }
        return { outboxId: undefined, created: false };
      }
      const catalogue = await readCatalogue(tx);
      const chosen = new Set<string>(input.modules);
      for (const code of chosen) {
        if (!entitled(code, chosen, catalogue)) {
          const missing = (catalogue.find((m) => m.code === code)?.dependsOn ?? []).filter(
            (d) => !chosen.has(d),
          );
          throw new AppError(
            'VALIDATION_FAILED',
            `${nameOf(catalogue, code)} needs ${missing.map((d) => nameOf(catalogue, d)).join(', ')}`,
            { module: code, missing },
          );
        }
      }
      await tx.$executeRaw`INSERT INTO app.tenant_settings (tenant_id) VALUES (${input.id}::uuid)`;
      // M2-3 (D-057): the own-brand manufacturer, named after the tenant, and operating hours.
      await tx.$executeRaw`
        INSERT INTO app.manufacturers (tenant_id, name, is_own_brand, created_by)
        VALUES (${input.id}::uuid, ${input.name}, true, ${adminId}::uuid)`;
      await insertOperatingHoursParameter(tx, input.id, adminId);
      await tx.$executeRaw`
        INSERT INTO app.tenant_file_controls (tenant_id) VALUES (${input.id}::uuid)`;
      for (const code of V1_MODULES) {
        await tx.$executeRaw`
          INSERT INTO app.tenant_modules (tenant_id, module_code, state, changed_by)
          VALUES (${input.id}::uuid, ${code}, ${chosen.has(code) ? 'active' : 'inactive'},
                  ${adminId}::uuid)`;
      }
      const outboxId = await this.inviteInTx(tx, input.id, input.name, input.firstAdmin, email, {
        token,
        hash,
      });
      if (!outboxId) throw new Error('A new tenant refused its first-admin invitation');
      await this.audit.record(tx, actor(adminId, input.id, requestId), {
        action: 'tenant.create',
        entityType: 'tenant',
        entityId: input.id,
        after: {
          name: input.name,
          modules: [...chosen].sort(),
          timezone: input.timezone ?? 'Asia/Kolkata',
          currency: input.currency ?? 'INR',
        },
      });
      return { outboxId, created: true };
    });
    if (result.outboxId) await this.enqueue(result.outboxId);
    return { id: input.id, created: result.created };
  }

  /**
   * Rule 2: re-send, or correct the name, email or phone of an admin who has not accepted yet.
   * The function writes the audit entry (tenant.first_admin_invited or _reinvited).
   */
  async inviteFirstAdmin(adminId: string, tenantId: string, input: FirstAdmin): Promise<void> {
    const tenant = await withPlatformAdmin(this.options.platform, adminId, (tx) =>
      this.tenantRow(tx, tenantId),
    );
    if (tenant.status !== 'active') throw suspended();
    // Counted after the tenant checks and before the transaction, as for other invitations.
    if (!(await this.firstAdminSends.take(`first-admin:${tenantId}`))) {
      throw new AppError('RATE_LIMITED', 'This invitation was sent too often; try again later');
    }
    const email = normaliseEmail(input.email);
    let outboxId: string | undefined;
    try {
      outboxId = await withPlatformAdmin(this.options.platform, adminId, async (tx) => {
        const id = await this.inviteInTx(tx, tenantId, tenant.name, input, email, newToken());
        if (!id) {
          const now = await this.tenantRow(tx, tenantId);
          if (now.status !== 'active') throw suspended();
          throw new AppError(
            'CONFLICT',
            'This organisation already has an active administrator. They can invite people themselves.',
            { reason: 'active_admin' },
          );
        }
        return id;
      });
    } catch (error) {
      if (isSerializationFailure(error)) {
        throw new AppError('CONFLICT', 'This person has just accepted the invitation', {
          reason: 'accepted_meanwhile',
        });
      }
      if (isUniqueViolation(error, 'memberships_one_per_email_per_tenant')) {
        throw new AppError(
          'EMAIL_IN_USE_IN_TENANT',
          'This email is already used by someone in this organisation',
        );
      }
      throw error;
    }
    await this.enqueue(outboxId);
  }

  /** Rule 4: suspend or activate, with a reason; audited. */
  async setStatus(
    adminId: string,
    tenantId: string,
    change: { status: 'active' | 'suspended'; reason: string; version: number },
    requestId: string,
  ): Promise<{ status: string; version: number }> {
    return withPlatformAdmin(this.options.platform, adminId, async (tx) => {
      const rows = await tx.$queryRaw<{ status: string; version: number }[]>`
        SELECT status, version FROM app.tenants WHERE id = ${tenantId}::uuid FOR UPDATE`;
      const row = rows[0];
      if (!row) throw new AppError('NOT_FOUND', 'Tenant not found');
      if (row.version !== change.version) {
        throw new AppError('VERSION_CONFLICT', 'This tenant was changed by someone else', {
          currentVersion: row.version,
        });
      }
      if (row.status === change.status) {
        throw new AppError('CONFLICT', `This tenant is already ${change.status}`);
      }
      await tx.$executeRaw`
        UPDATE app.tenants SET status = ${change.status}, updated_at = now(), version = version + 1
        WHERE id = ${tenantId}::uuid`;
      await this.audit.record(tx, actor(adminId, tenantId, requestId), {
        action: change.status === 'suspended' ? 'tenant.suspend' : 'tenant.activate',
        entityType: 'tenant',
        entityId: tenantId,
        reason: change.reason,
        before: { status: row.status },
        after: { status: change.status },
      });
      return { status: change.status, version: row.version + 1 };
    });
  }

  /** Rule 5: on needs its dependencies; off is refused while an active module depends on it. */
  async setModule(
    adminId: string,
    tenantId: string,
    code: string,
    state: 'active' | 'inactive',
    requestId: string,
  ): Promise<ModuleState[]> {
    if (!(V1_MODULES as readonly string[]).includes(code)) {
      throw new AppError('VALIDATION_FAILED', 'This module is not available in this version');
    }
    return withPlatformAdmin(this.options.platform, adminId, async (tx) => {
      // One module change at a time for each tenant, so the dependency check stays true.
      await tx.$executeRaw`
        SELECT pg_advisory_xact_lock(hashtextextended(${`modules:${tenantId}`}, 0))`;
      await this.tenantRow(tx, tenantId);
      const catalogue = await readCatalogue(tx);
      const modules = await moduleStates(tx, tenantId);
      const active = new Set(modules.filter((m) => m.state === 'active').map((m) => m.code));
      if (active.has(code) === (state === 'active')) return modules;
      if (state === 'active') {
        const missing = (catalogue.find((m) => m.code === code)?.dependsOn ?? []).filter(
          (d) => !entitled(d, active, catalogue),
        );
        if (missing.length > 0) {
          throw new AppError(
            'CONFLICT',
            `Turn on ${missing.map((d) => nameOf(catalogue, d)).join(', ')} first: ${nameOf(catalogue, code)} depends on it.`,
            { missing },
          );
        }
      } else {
        const dependents = modules
          .filter((m) => m.state === 'active' && m.dependsOn.includes(code))
          .map((m) => m.code);
        if (dependents.length > 0) {
          const names = dependents.map((d) => nameOf(catalogue, d)).join(', ');
          throw new AppError(
            'CONFLICT',
            `${names} depends on ${nameOf(catalogue, code)}. Turn off ${names} first.`,
            { dependents },
          );
        }
      }
      // Only the state changes: turning a module off deletes nothing (D-005).
      await tx.$executeRaw`
        INSERT INTO app.tenant_modules (tenant_id, module_code, state, changed_by)
        VALUES (${tenantId}::uuid, ${code}, ${state}, ${adminId}::uuid)
        ON CONFLICT (tenant_id, module_code) DO UPDATE
          SET state = EXCLUDED.state, changed_at = now(), changed_by = EXCLUDED.changed_by,
              version = app.tenant_modules.version + 1`;
      await this.audit.record(tx, actor(adminId, tenantId, requestId), {
        action: state === 'active' ? 'tenant_module.activate' : 'tenant_module.deactivate',
        entityType: 'tenant',
        entityId: tenantId,
        before: { module: code, state: state === 'active' ? 'inactive' : 'active' },
        after: { module: code, state },
      });
      return moduleStates(tx, tenantId);
    });
  }

  getPlatformSettings(adminId: string): Promise<Versioned<PlatformSettings>> {
    return withPlatformAdmin(this.options.platform, adminId, (tx) =>
      this.settings.getPlatformSettings(tx),
    );
  }

  updatePlatformSettings(
    adminId: string,
    patch: unknown,
    version: number,
    requestId: string,
  ): Promise<Versioned<PlatformSettings>> {
    return withPlatformAdmin(this.options.platform, adminId, (tx) =>
      this.settings.updatePlatformSettings(
        tx,
        { tenantId: null, userId: adminId, kind: 'platform_admin', requestId },
        patch,
        version,
      ),
    );
  }

  private async tenantRow(tx: Tx, tenantId: string): Promise<{ name: string; status: string }> {
    const rows = await tx.$queryRaw<{ name: string; status: string }[]>`
      SELECT name, status FROM app.tenants WHERE id = ${tenantId}::uuid`;
    if (!rows[0]) throw new AppError('NOT_FOUND', 'Tenant not found');
    return rows[0];
  }

  /** The function call, then the email; undefined when the function returns no row. */
  private async inviteInTx(
    tx: Tx,
    tenantId: string,
    tenantName: string,
    input: FirstAdmin,
    email: string,
    token: { token: string; hash: Buffer },
  ): Promise<string | undefined> {
    const { invitationLinkDays } = (await this.settings.getTenantSettings(tx, tenantId)).settings;
    const expires = await tx.$queryRaw<{ at: Date }[]>`
      SELECT now() + make_interval(days => ${invitationLinkDays}::int) AS at`;
    const expiresAt = expires[0]?.at ?? new Date();
    const rows = await tx.$queryRaw<{ membership_id: string }[]>`
      SELECT membership_id::text AS membership_id
      FROM app.platform_invite_first_admin(${tenantId}::uuid, ${input.name}::text, ${email}::text,
             ${input.phone ?? null}::text, ${token.hash}::bytea, ${expiresAt}::timestamptz)`;
    if (!rows[0]) return undefined;
    return queueAuthEmail(tx, this.options.keyring, {
      kind: 'invitation',
      toEmail: email,
      token: token.token,
      tokenExpiresAt: expiresAt,
      data: { tenantName },
    });
  }

  private async enqueue(outboxId: string): Promise<void> {
    if (!this.options.enqueueAuthEmail) return;
    await Promise.race([
      this.options.enqueueAuthEmail(outboxId),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]).catch(() => logger.warn({ event: 'auth_email.enqueue_failed', id: outboxId }));
  }
}

const suspended = () =>
  new AppError('CONFLICT', 'This organisation is suspended. Activate it first.', {
    reason: 'suspended',
  });

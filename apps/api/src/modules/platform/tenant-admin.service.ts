import { V1_MODULES, readCatalogue } from '../../common/access/modules.js';
import type { AuditService } from '../../common/audit/audit.service.js';
import type { AuthServiceOptions } from '../../common/auth/auth.service.js';
import { withTenant } from '../../common/db/transactions.js';
import { AppError } from '../../common/errors/app-error.js';
import type { TenantSettings } from '../../common/settings/schemas.js';
import type { SettingsService, Versioned } from '../../common/settings/settings.service.js';
import type { ProfilePatch } from './tenant-schemas.js';

// The tenant admin's own organisation (M1-10, FR-PLT-003, D-047), on mc_app for the session's
// tenant. A tenant admin may change the company profile and the tenant settings only; status
// and modules are read-only here (mc_app has no grant on tenants.status and only SELECT on
// tenant_modules, so the database refuses as well).

export interface TenantActor {
  tenantId: string;
  userId: string;
  requestId: string;
}

interface ProfileRow {
  id: string;
  name: string;
  legal_name: string | null;
  status: string;
  timezone: string;
  currency: string;
  locale: string;
  date_format: string;
  address: unknown;
  service_phone: string | null;
  version: number;
}

const toProfile = (row: ProfileRow) => ({
  id: row.id,
  name: row.name,
  legalName: row.legal_name,
  status: row.status,
  timezone: row.timezone,
  currency: row.currency,
  locale: row.locale,
  dateFormat: row.date_format,
  address: row.address ?? null,
  servicePhone: row.service_phone,
  version: row.version,
});
export type TenantProfile = ReturnType<typeof toProfile>;

export class TenantAdminService {
  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  getProfile(tenantId: string): Promise<TenantProfile> {
    return withTenant(this.options.app, tenantId, async (tx) => {
      const rows = await tx.$queryRaw<ProfileRow[]>`
        SELECT id::text AS id, name, legal_name, status, timezone, trim(currency) AS currency,
               locale, date_format, address, service_phone, version
        FROM app.tenants WHERE id = ${tenantId}::uuid`;
      if (!rows[0]) throw new AppError('NOT_FOUND', 'Organisation not found');
      return toProfile(rows[0]);
    });
  }

  /** Profile columns only, with a version check and an audit entry. */
  updateProfile(actor: TenantActor, patch: ProfilePatch): Promise<TenantProfile> {
    return withTenant(this.options.app, actor.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<ProfileRow[]>`
        SELECT id::text AS id, name, legal_name, status, timezone, trim(currency) AS currency,
               locale, date_format, address, service_phone, version
        FROM app.tenants WHERE id = ${actor.tenantId}::uuid FOR UPDATE`;
      const row = rows[0];
      if (!row) throw new AppError('NOT_FOUND', 'Organisation not found');
      if (row.version !== patch.version) {
        throw new AppError('VERSION_CONFLICT', 'The profile was changed by someone else', {
          currentVersion: row.version,
        });
      }
      const before = toProfile(row);
      // The patch over the current values; only the profile columns are written.
      const next = { ...before, ...patch };
      await tx.$executeRaw`
        UPDATE app.tenants
        SET name = ${next.name}, legal_name = ${next.legalName}, address = ${
          next.address === null ? null : JSON.stringify(next.address)
        }::jsonb, timezone = ${next.timezone}, currency = ${next.currency},
            locale = ${next.locale}, date_format = ${next.dateFormat},
            service_phone = ${next.servicePhone}, updated_at = now(), version = version + 1
        WHERE id = ${actor.tenantId}::uuid`;
      const after = await tx.$queryRaw<ProfileRow[]>`
        SELECT id::text AS id, name, legal_name, status, timezone, trim(currency) AS currency,
               locale, date_format, address, service_phone, version
        FROM app.tenants WHERE id = ${actor.tenantId}::uuid`;
      const profile = toProfile(after[0] as ProfileRow);
      await this.audit.record(
        tx,
        {
          tenantId: actor.tenantId,
          userId: actor.userId,
          kind: 'user',
          requestId: actor.requestId,
        },
        {
          action: 'tenant.profile_update',
          entityType: 'tenant',
          entityId: actor.tenantId,
          before,
          after: profile,
        },
      );
      return profile;
    });
  }

  getSettings(tenantId: string): Promise<Versioned<TenantSettings>> {
    return withTenant(this.options.app, tenantId, (tx) =>
      this.settings.getTenantSettings(tx, tenantId),
    );
  }

  updateSettings(
    actor: TenantActor,
    patch: unknown,
    version: number,
  ): Promise<Versioned<TenantSettings>> {
    return withTenant(this.options.app, actor.tenantId, (tx) =>
      this.settings.updateTenantSettings(
        tx,
        {
          tenantId: actor.tenantId,
          userId: actor.userId,
          kind: 'user',
          requestId: actor.requestId,
        },
        patch,
        version,
      ),
    );
  }

  /** Read-only: modules are turned on and off by TES only. */
  modules(tenantId: string) {
    return withTenant(this.options.app, tenantId, async (tx) => {
      const catalogue = await readCatalogue(tx);
      const rows = await tx.$queryRaw<{ module_code: string; state: string }[]>`
        SELECT module_code, state FROM app.tenant_modules`;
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
    });
  }
}

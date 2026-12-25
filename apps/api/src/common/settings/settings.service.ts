import { Injectable } from '@nestjs/common';
import type { z } from 'zod';
import { type AuditActor, AuditService } from '../audit/audit.service.js';
import type { Tx } from '../db/prisma.js';
import { AppError } from '../errors/app-error.js';
import {
  type PlatformSettings,
  type TenantSettings,
  platformSettingsPatchSchema,
  platformSettingsSchema,
  tenantSettingsPatchSchema,
  tenantSettingsSchema,
} from '@machinecare/shared';

// Reads settings with defaults applied, and updates them with validation, an optimistic
// version check and an audit entry, all in the caller's transaction. Only values someone has
// set are stored, so a later change to a default reaches every tenant that never set it.

export interface Versioned<T> {
  settings: T;
  version: number;
}

type Stored = Record<string, unknown>;

function storedObject(value: unknown): Stored {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Stored)
    : {};
}

/** Defaults applied; a stored value that no longer validates is a server error, never ignored. */
function withDefaults<S extends z.ZodType>(schema: S, stored: unknown, what: string): z.infer<S> {
  const parsed = schema.safeParse(storedObject(stored));
  if (!parsed.success) throw new Error(`Stored ${what} do not match their schema`);
  return parsed.data;
}

@Injectable()
export class SettingsService {
  constructor(private readonly audit: AuditService) {}

  /** In withTenant(): the tenant's settings. A tenant without a row gets the defaults. */
  async getTenantSettings(tx: Tx, tenantId: string): Promise<Versioned<TenantSettings>> {
    const row = await tx.tenant_settings.findUnique({ where: { tenant_id: tenantId } });
    return {
      settings: withDefaults(tenantSettingsSchema, row?.settings, 'tenant settings'),
      version: row?.version ?? 0,
    };
  }

  /** In withTenant(), for a tenant admin (tenant.settings.edit). */
  async updateTenantSettings(
    tx: Tx,
    actor: AuditActor & { tenantId: string },
    patch: unknown,
    expectedVersion: number,
  ): Promise<Versioned<TenantSettings>> {
    const changes = tenantSettingsPatchSchema.parse(patch);
    const row = await tx.tenant_settings.findUnique({ where: { tenant_id: actor.tenantId } });
    if (!row) throw new AppError('NOT_FOUND', 'Tenant settings not found');
    const before = storedObject(row.settings);
    const after = { ...before, ...changes };
    const settings = tenantSettingsSchema.parse(after);
    const { count } = await tx.tenant_settings.updateMany({
      where: { tenant_id: actor.tenantId, version: expectedVersion },
      data: { settings: after, version: { increment: 1 }, updated_at: new Date() },
    });
    if (count !== 1) {
      throw new AppError('VERSION_CONFLICT', 'The settings were changed by someone else', {
        currentVersion: row.version,
      });
    }
    await this.audit.record(tx, actor, {
      action: 'tenant_settings.update',
      entityType: 'tenant_settings',
      entityId: actor.tenantId,
      before,
      after,
    });
    return { settings, version: expectedVersion + 1 };
  }

  /** On mc_auth (sign-in rules) or mc_platform. */
  async getPlatformSettings(tx: Tx): Promise<Versioned<PlatformSettings>> {
    const row = await tx.platform_settings.findUnique({ where: { id: 1 } });
    if (!row) throw new Error('platform_settings row is missing');
    return {
      settings: withDefaults(platformSettingsSchema, row.settings, 'platform settings'),
      version: row.version,
    };
  }

  /** On mc_platform, for a TES admin. Audited with no tenant. */
  async updatePlatformSettings(
    tx: Tx,
    actor: AuditActor & { tenantId: null; kind: 'platform_admin' },
    patch: unknown,
    expectedVersion: number,
  ): Promise<Versioned<PlatformSettings>> {
    const changes = platformSettingsPatchSchema.parse(patch);
    const row = await tx.platform_settings.findUnique({ where: { id: 1 } });
    if (!row) throw new Error('platform_settings row is missing');
    const before = storedObject(row.settings);
    const after = { ...before, ...changes };
    const settings = platformSettingsSchema.parse(after);
    const { count } = await tx.platform_settings.updateMany({
      where: { id: 1, version: expectedVersion },
      data: { settings: after, version: { increment: 1 }, updated_at: new Date() },
    });
    if (count !== 1) {
      throw new AppError('VERSION_CONFLICT', 'The settings were changed by someone else', {
        currentVersion: row.version,
      });
    }
    await this.audit.record(tx, actor, {
      action: 'platform_settings.update',
      entityType: 'platform_settings',
      before,
      after,
    });
    return { settings, version: expectedVersion + 1 };
  }
}

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { expectAuditEntry } from '../audit/testing/expect-audit.js';
import { createDbClient, type DbClient } from '../db/prisma.js';
import { seedTwoTenants, type TenantFixture } from '../db/testing/seed-helpers.js';
import { testDatabaseUrl, testPools } from '../db/testing/test-databases.js';
import { withSignIn, withTenant } from '../db/transactions.js';
import { SettingsService } from './settings.service.js';

// Typed tenant and platform settings with defaults (architecture 2.1, 3.2, 3.3; M1-5 c).

const pools = testPools();
const client = (role: 'app' | 'auth' | 'platform'): DbClient =>
  createDbClient({ connectionString: testDatabaseUrl(role), maxConnections: 1 });
const app = client('app');
const auth = client('auth');
const platform = client('platform');
const settings = new SettingsService(new AuditService());
let f: TenantFixture;
let platformVersionAtStart: number;
let platformSettingsAtStart: unknown;

beforeAll(async () => {
  f = await seedTwoTenants(pools);
  // Tenant creation (M1-10) inserts this row; here mc_platform does it directly.
  for (const tenantId of [f.tenantA, f.tenantB]) {
    await pools.platform.query('INSERT INTO app.tenant_settings (tenant_id) VALUES ($1)', [
      tenantId,
    ]);
  }
  const { rows } = await pools.platform.query<{ settings: unknown; version: number }>(
    'SELECT settings, version FROM app.platform_settings WHERE id = 1',
  );
  platformSettingsAtStart = rows[0]?.settings;
  platformVersionAtStart = rows[0]?.version ?? 0;
});

afterAll(async () => {
  // Leave the shared platform row as it was found (other runs read it).
  await pools.platform.query(
    'UPDATE app.platform_settings SET settings = $1, version = version + 1 WHERE id = 1',
    [platformSettingsAtStart],
  );
  await Promise.all([app.$disconnect(), auth.$disconnect(), platform.$disconnect()]);
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

const adminOfA = () => ({ tenantId: f.tenantA, userId: f.userId, kind: 'user' as const });

describe('tenant settings (M1-5 c)', () => {
  it('a tenant with nothing stored gets the defaults (D-034: 90 days)', async () => {
    const result = await withTenant(app, f.tenantA, (tx) =>
      settings.getTenantSettings(tx, f.tenantA),
    );
    expect(result).toEqual({
      settings: {
        engineerHistoryDays: 90,
        invitationLinkDays: 7,
        fileLimits: { imageMb: 10, pdfMb: 25, csvMb: 20 }, // M2-5
      },
      version: 1,
    });
  });

  it('updates with a version check, stores only what was set, and writes an audit entry', async () => {
    const updated = await withTenant(app, f.tenantA, async (tx) => {
      const result = await settings.updateTenantSettings(
        tx,
        adminOfA(),
        { engineerHistoryDays: 120 },
        1,
      );
      const entry = await expectAuditEntry(tx, {
        action: 'tenant_settings.update',
        entityId: f.tenantA,
      });
      expect(entry).toMatchObject({ before: {}, after: { engineerHistoryDays: 120 } });
      return result;
    });
    expect(updated).toEqual({
      settings: {
        engineerHistoryDays: 120,
        invitationLinkDays: 7,
        fileLimits: { imageMb: 10, pdfMb: 25, csvMb: 20 },
      },
      version: 2,
    });
    const stored = await withTenant(app, f.tenantA, (tx) =>
      tx.tenant_settings.findUnique({ where: { tenant_id: f.tenantA } }),
    );
    expect(stored?.settings).toEqual({ engineerHistoryDays: 120 });
  });

  it('refuses a stale version with VERSION_CONFLICT and changes nothing', async () => {
    await expect(
      withTenant(app, f.tenantA, (tx) =>
        settings.updateTenantSettings(tx, adminOfA(), { engineerHistoryDays: 30 }, 1),
      ),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT', details: { currentVersion: 2 } });
    const result = await withTenant(app, f.tenantA, (tx) =>
      settings.getTenantSettings(tx, f.tenantA),
    );
    expect(result.settings.engineerHistoryDays).toBe(120);
  });

  it.each([
    [{ engineerHistoryDays: 0 }],
    [{ engineerHistoryDays: 1.5 }],
    [{ engineerHistoryDays: '90' }],
    [{ unknownSetting: true }],
  ])('refuses an invalid change %j', async (patch) => {
    await expect(
      withTenant(app, f.tenantA, (tx) => settings.updateTenantSettings(tx, adminOfA(), patch, 2)),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it('each tenant sees only its own settings (row-level security)', async () => {
    const b = await withTenant(app, f.tenantB, (tx) => settings.getTenantSettings(tx, f.tenantB));
    expect(b.settings.engineerHistoryDays).toBe(90);
    // Asking tenant B's transaction for tenant A's row finds nothing, so defaults, version 0.
    const crossed = await withTenant(app, f.tenantB, (tx) =>
      settings.getTenantSettings(tx, f.tenantA),
    );
    expect(crossed.version).toBe(0);
    await expect(
      withTenant(app, f.tenantB, (tx) =>
        settings.updateTenantSettings(
          tx,
          { ...adminOfA(), tenantId: f.tenantA },
          { engineerHistoryDays: 5 },
          2,
        ),
      ),
    ).rejects.toThrow();
  });

  it('a stored value that no longer validates is a server error, never silently ignored', async () => {
    await pools.platform.query(
      `UPDATE app.tenant_settings SET settings = '{"engineerHistoryDays": -1}' WHERE tenant_id = $1`,
      [f.tenantB],
    );
    await expect(
      withTenant(app, f.tenantB, (tx) => settings.getTenantSettings(tx, f.tenantB)),
    ).rejects.toThrow('Stored tenant settings do not match their schema');
  });
});

describe('platform settings (M1-5 c)', () => {
  it('mc_auth reads them with the defaults from architecture 8.1 to 8.3', async () => {
    await pools.platform.query(`UPDATE app.platform_settings SET settings = '{}' WHERE id = 1`);
    const result = await withSignIn(auth, f.userId, (tx) => settings.getPlatformSettings(tx));
    expect(result.settings).toEqual({
      sessionLimits: {
        admin: { idleSeconds: 43_200, absoluteSeconds: 604_800 },
        standard: { idleSeconds: 604_800, absoluteSeconds: 2_592_000 },
      },
      mfaRepromptDays: 30,
      passwordResetLinkMinutes: 30,
      adminSetupLinkMinutes: 30,
      reauthenticationMinutes: 5,
      signInLimits: {
        accountFailures: 5,
        ipFailures: 50,
        windowMinutes: 15,
        lockMinutes: [5, 10, 15],
      },
      resetRequestLimits: { perAccountPerHour: 3, perIpPerHour: 20 },
      emailChangeLinkHours: 24,
    });
    expect(platformVersionAtStart).toBeGreaterThan(0);
  });

  it('mc_platform updates them with a version check and a platform audit entry', async () => {
    const actor = { tenantId: null, userId: f.userId, kind: 'platform_admin' as const };
    const version = (await platform.$transaction((tx) => settings.getPlatformSettings(tx))).version;
    const result = await platform.$transaction(async (tx) => {
      const updated = await settings.updatePlatformSettings(
        tx,
        actor,
        { mfaRepromptDays: 14 },
        version,
      );
      await expectAuditEntry(tx, {
        action: 'platform_settings.update',
        tenantId: null,
        actorUserId: f.userId,
      });
      return updated;
    });
    expect(result.settings.mfaRepromptDays).toBe(14);
    expect(result.version).toBe(version + 1);
    await expect(
      platform.$transaction((tx) =>
        settings.updatePlatformSettings(tx, actor, { mfaRepromptDays: 7 }, version),
      ),
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' });
  });

  it('refuses session limits where idle exceeds absolute', async () => {
    const actor = { tenantId: null, userId: f.userId, kind: 'platform_admin' as const };
    const version = (await platform.$transaction((tx) => settings.getPlatformSettings(tx))).version;
    const limit = { idleSeconds: 90_000, absoluteSeconds: 3_600 };
    await expect(
      platform.$transaction((tx) =>
        settings.updatePlatformSettings(
          tx,
          actor,
          { sessionLimits: { admin: limit, standard: limit } },
          version,
        ),
      ),
    ).rejects.toBeInstanceOf(ZodError);
  });

  it('mc_app cannot read platform settings at all', async () => {
    await expect(
      withTenant(app, f.tenantA, (tx) => settings.getPlatformSettings(tx)),
    ).rejects.toThrow(/permission denied/);
  });
});

describe('D-072: new settings keep to their allowed ranges', () => {
  it('invitation link 1 to 14 days; reset requests 1 to 10 per account and 10 to 100 per IP; email-change link 1 to 48 hours', async () => {
    const { tenantSettingsPatchSchema, platformSettingsPatchSchema } =
      await import('@machinecare/shared');
    for (const days of [1, 7, 14])
      expect(tenantSettingsPatchSchema.safeParse({ invitationLinkDays: days }).success).toBe(true);
    for (const days of [0, 15, 7.5])
      expect(tenantSettingsPatchSchema.safeParse({ invitationLinkDays: days }).success).toBe(false);
    const limits = (perAccountPerHour: number, perIpPerHour: number) =>
      platformSettingsPatchSchema.safeParse({
        resetRequestLimits: { perAccountPerHour, perIpPerHour },
      }).success;
    expect([limits(1, 10), limits(10, 100), limits(3, 20)]).toEqual([true, true, true]);
    expect([limits(0, 20), limits(11, 20), limits(3, 9), limits(3, 101)]).toEqual([
      false,
      false,
      false,
      false,
    ]);
    const hours = (h: number) =>
      platformSettingsPatchSchema.safeParse({ emailChangeLinkHours: h }).success;
    expect([hours(1), hours(48), hours(0), hours(49)]).toEqual([true, true, false, false]);
  });
});

describe('updates store only what was changed', () => {
  it('a patch carries no defaults, for tenant and platform settings', async () => {
    const { tenantSettingsPatchSchema, platformSettingsPatchSchema } =
      await import('@machinecare/shared');
    expect(tenantSettingsPatchSchema.parse({ engineerHistoryDays: 120 })).toEqual({
      engineerHistoryDays: 120,
    });
    expect(tenantSettingsPatchSchema.parse({})).toEqual({});
    expect(platformSettingsPatchSchema.parse({ mfaRepromptDays: 14 })).toEqual({
      mfaRepromptDays: 14,
    });
    expect(tenantSettingsPatchSchema.safeParse({ unknown: 1 }).success).toBe(false);
  });
});

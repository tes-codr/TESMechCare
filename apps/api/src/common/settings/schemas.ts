import { z } from 'zod';

// Typed tenant and platform settings with defaults (architecture 2.1, 3.2, 3.3; trade-off 7).
// Stored as jsonb; a missing value takes its default, so a new setting needs no migration.
// Only settings whose defaults are decided are listed; each later task adds its own, with
// its value confirmed first. Updates are validated strictly (unknown keys refused).

const HOUR = 3_600;
const DAY = 86_400;

const days = (max: number) => z.int().min(1).max(max);

/** tenant_settings.settings */
export const tenantSettingsSchema = z.object({
  /** Engineer's read-only access after their last job on a machine closes (D-034). */
  engineerHistoryDays: days(3_650).default(90),
});
export type TenantSettings = z.infer<typeof tenantSettingsSchema>;
export const tenantSettingsPatchSchema = tenantSettingsSchema.partial().strict();

const sessionLimit = z
  .object({
    idleSeconds: z
      .int()
      .min(300)
      .max(90 * DAY),
    absoluteSeconds: z
      .int()
      .min(HOUR)
      .max(365 * DAY),
  })
  .refine((limit) => limit.idleSeconds <= limit.absoluteSeconds, {
    message: 'idleSeconds cannot exceed absoluteSeconds',
  });

/** platform_settings.settings (architecture 8.1, 8.2, 8.3). */
export const platformSettingsSchema = z.object({
  sessionLimits: z
    .object({
      /** TES admins and tenant admins. */
      admin: sessionLimit,
      /** Everyone else. */
      standard: sessionLimit,
    })
    .default({
      admin: { idleSeconds: 12 * HOUR, absoluteSeconds: 7 * DAY },
      standard: { idleSeconds: 7 * DAY, absoluteSeconds: 30 * DAY },
    }),
  mfaRepromptDays: days(365).default(30),
  passwordResetLinkMinutes: z
    .int()
    .min(5)
    .max(24 * 60)
    .default(30),
  adminSetupLinkMinutes: z
    .int()
    .min(5)
    .max(24 * 60)
    .default(30),
  reauthenticationMinutes: z.int().min(1).max(60).default(5),
  /**
   * Sign-in and re-authentication limits (architecture 8.2; values to confirm). Failures per
   * account and attempts per IP address within the window; each further lock in a day lasts
   * longer, but never more than 15 minutes, so nobody can lock someone else out for long.
   */
  signInLimits: z
    .object({
      accountFailures: z.int().min(3).max(20),
      ipAttempts: z.int().min(10).max(1_000),
      windowMinutes: z.int().min(1).max(60),
      lockMinutes: z.array(z.int().min(1).max(15)).min(1).max(5),
    })
    .default({ accountFailures: 5, ipAttempts: 30, windowMinutes: 15, lockMinutes: [5, 10, 15] }),
});
export type PlatformSettings = z.infer<typeof platformSettingsSchema>;
export const platformSettingsPatchSchema = platformSettingsSchema.partial().strict();

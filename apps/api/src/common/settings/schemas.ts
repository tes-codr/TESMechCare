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
});
export type PlatformSettings = z.infer<typeof platformSettingsSchema>;
export const platformSettingsPatchSchema = platformSettingsSchema.partial().strict();

import { z } from 'zod';

// Typed tenant and platform settings with defaults (architecture 2.1, 3.2, 3.3; trade-off 7).
// Stored as jsonb; a missing value takes its default, so a new setting needs no migration.
// Only settings whose defaults are decided are listed; each later task adds its own, with
// its value confirmed first. Updates are validated strictly (unknown keys refused).

const HOUR = 3_600;

/**
 * A strict schema for updates: every field optional and **without its default**, so a patch
 * holds only what the person changed. (`.partial()` keeps defaults, and would store every
 * default with the first update, so later default changes would no longer apply.)
 */
function patchSchemaOf<S extends z.ZodObject>(schema: S) {
  const shape = Object.fromEntries(
    Object.entries(schema.shape).map(([key, field]) => [
      key,
      (field instanceof z.ZodDefault
        ? (field.unwrap() as z.ZodType)
        : (field as z.ZodType)
      ).optional(),
    ]),
  );
  return z.object(shape).strict() as unknown as z.ZodType<Partial<z.infer<S>>>;
}
const DAY = 86_400;

const days = (max: number) => z.int().min(1).max(max);

/** tenant_settings.settings */
export const tenantSettingsSchema = z.object({
  /** Engineer's read-only access after their last job on a machine closes (D-034). */
  engineerHistoryDays: days(3_650).default(90),
  /** How long an invitation link works; the tenant admin may change it (D-072). */
  invitationLinkDays: z.int().min(1).max(14).default(7),
  /** Upload size limits in MB per type (architecture 7.1, M2-5). */
  fileLimits: z
    .object({
      imageMb: z.int().min(1).max(50),
      pdfMb: z.int().min(1).max(50),
      csvMb: z.int().min(1).max(50),
    })
    .default({ imageMb: 10, pdfMb: 25, csvMb: 20 }),
});
export type TenantSettings = z.infer<typeof tenantSettingsSchema>;
export const tenantSettingsPatchSchema = patchSchemaOf(tenantSettingsSchema);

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
   * Sign-in and re-authentication limits (architecture 8.2, D-070). Failed passwords per
   * account (or known device) and per IP address (IPv6: per /64) within the window; each
   * further lock in a day lasts longer, but never more than 15 minutes.
   */
  signInLimits: z
    .object({
      accountFailures: z.int().min(3).max(20),
      ipFailures: z.int().min(10).max(1_000),
      windowMinutes: z.int().min(1).max(60),
      lockMinutes: z.array(z.int().min(1).max(15)).min(1).max(5),
    })
    .default({ accountFailures: 5, ipFailures: 50, windowMinutes: 15, lockMinutes: [5, 10, 15] }),
  /**
   * Password-reset requests per hour (D-072). Over the account limit the response is the same
   * and nothing is sent; over the IP limit the request is refused. Failed link tokens (inspect,
   * accept, reset) count against the same per-IP number. Separate from signInLimits: reset
   * requests never lock sign-in.
   */
  resetRequestLimits: z
    .object({
      perAccountPerHour: z.int().min(1).max(10),
      perIpPerHour: z.int().min(10).max(100),
    })
    .default({ perAccountPerHour: 3, perIpPerHour: 20 }),
  /** Email-change link, for M6 (D-072). */
  emailChangeLinkHours: z.int().min(1).max(48).default(24),
});
export type PlatformSettings = z.infer<typeof platformSettingsSchema>;
export const platformSettingsPatchSchema = patchSchemaOf(platformSettingsSchema);

import { z } from 'zod';

// Readings and the machine timeline (M2-8, FR-MCH-006 V1 part, FR-MNT-001 hours source,
// FR-SRV-008 history part). Strict objects: unknown fields are refused. A reading's ID is made
// by the browser, so a repeated request adds nothing.

const version = z.number().int().positive();
const date = z.iso.date('Enter a date such as 2026-12-31');

/** numeric(14,3): up to 11 digits before the point and 3 after; temperatures may be negative. */
export const readingValue = z
  .number('Enter a number')
  .min(-99_999_999_999.999, 'This value is too small')
  .max(99_999_999_999.999, 'This value is too large')
  .refine((v) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6, {
    message: 'Use at most 3 decimal places',
  });

export const newReadingSchema = z
  .object({
    id: z.uuid(),
    parameterId: z.uuid(),
    value: readingValue,
    /** Must be the parameter's unit (rule 1); the form fills it in. */
    unit: z.string().trim().min(1, 'Enter the unit').max(20),
    /** When it was read on the machine; at most 5 minutes ahead of now (rule 1). */
    observedAt: z.iso.datetime({ offset: true, message: 'Enter the date and time it was read' }),
  })
  .strict();
export type NewReading = z.infer<typeof newReadingSchema>;

export const READING_STATUSES = ['accepted', 'pending_review', 'rejected'] as const;

/** Review (rule 3): accept, or reject with a reason; with the version the reviewer saw. */
export const readingReviewSchema = z
  .object({
    version,
    status: z.enum(['accepted', 'rejected']),
    reason: z.string().trim().max(500).optional(),
  })
  .strict()
  .refine((r) => r.status === 'accepted' || Boolean(r.reason), {
    message: 'Say why the reading is rejected',
    path: ['reason'],
  });

export const readingsQuerySchema = z
  .object({
    parameterId: z.uuid().optional(),
    status: z.enum(READING_STATUSES).optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

/** Readings waiting for review across the tenant (rule 3). */
export const readingsToReviewQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();

/** Timeline (rule 5): newest first, by kind and by dates in the tenant's time zone. */
export const timelineQuerySchema = z
  .object({
    kind: z
      .string()
      .regex(/^[a-z][a-z0-9_.]{2,60}$/)
      .optional(),
    from: date.optional(),
    to: date.optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict()
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: 'The first date must be on or before the last',
    path: ['to'],
  });
export type TimelineQuery = z.infer<typeof timelineQuerySchema>;

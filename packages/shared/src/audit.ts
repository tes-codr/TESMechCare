import { z } from 'zod';

// Audit list filters (M1-12): the API parses them, the screens build them.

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

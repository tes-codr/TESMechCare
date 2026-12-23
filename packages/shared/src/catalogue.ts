import { z } from 'zod';

// Catalogue input (M2-3, FR-MCH-002, FR-MCH-004 V1 part, OD-15, D-057): manufacturers, product
// models with a flat component list, and reading parameters. Strict objects: unknown fields are
// refused. IDs of new records are made by the browser, so a repeated request adds nothing.

const name = (max: number) => z.string().trim().min(1, 'Enter a name').max(max);
const optionalText = z.string().trim().max(100).nullable().optional();
const version = z.number().int().positive();

export const newManufacturerSchema = z.object({ id: z.uuid(), name: name(200) }).strict();
export const manufacturerPatchSchema = z
  .object({ version, name: name(200).optional(), active: z.boolean().optional() })
  .strict();

export const newModelSchema = z
  .object({
    id: z.uuid(),
    manufacturerId: z.uuid(),
    family: optionalText,
    model: name(100),
    variant: optionalText,
  })
  .strict();
/** The manufacturer never changes: machines are tied to the model's manufacturer. */
export const modelPatchSchema = z
  .object({
    version,
    family: optionalText,
    model: name(100).optional(),
    variant: optionalText,
    active: z.boolean().optional(),
  })
  .strict();

export const newComponentSchema = z.object({ id: z.uuid(), name: name(100) }).strict();
export const componentPatchSchema = z
  .object({ version, name: name(100).optional(), active: z.boolean().optional() })
  .strict();

/** Lower-case code, as the database requires (`^[a-z][a-z0-9_]{0,39}$`). */
export const READING_CODE = /^[a-z][a-z0-9_]{0,39}$/;
export const OPERATING_HOURS = 'operating_hours';

export const newReadingParameterSchema = z
  .object({
    id: z.uuid(),
    code: z
      .string()
      .trim()
      .regex(READING_CODE, 'Lower-case letters, digits and _, starting with a letter'),
    name: name(100),
    unit: z.string().trim().min(1, 'Enter the unit').max(20),
    /** NULL: every model. */
    modelId: z.uuid().nullable().optional(),
    /** A lower value than the last accepted reading goes to review (hours, counters). */
    increasing: z.boolean().default(false),
  })
  .strict();
/** The code and model never change: readings refer to the parameter. */
export const readingParameterPatchSchema = z
  .object({
    version,
    name: name(100).optional(),
    unit: z.string().trim().min(1, 'Enter the unit').max(20).optional(),
    increasing: z.boolean().optional(),
    active: z.boolean().optional(),
  })
  .strict();

export const modelsQuerySchema = z
  .object({
    manufacturerId: z.uuid().optional(),
    includeInactive: z.enum(['true', 'false']).default('false'),
  })
  .strict();

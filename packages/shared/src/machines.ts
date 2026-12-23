import { z } from 'zod';

// Machine input (M2-6, FR-MCH-001, FR-MCH-002, FR-MCH-004 V1 part, FR-INS-006 approval part).
// Strict objects: unknown fields are refused. New records use IDs made by the browser, so a
// repeated request adds nothing. The Machine ID is that UUID and never comes from a serial.
// Owner changes, distributor link changes, replacement and retirement come in M2-7.

const text = (max: number) => z.string().trim().max(max);
const required = (max: number, message: string) => z.string().trim().min(1, message).max(max);
const version = z.number().int().positive();
const date = z.iso.date('Enter a date such as 2026-12-31');

/** Spaces and case do not count when serials are compared (OD-15); the API stores both forms. */
export const serialNumber = required(100, 'Enter the serial number').regex(
  /^[^\p{Cc}]+$/u,
  'A serial number cannot contain control characters',
);

export const APPROVAL_STATUSES = ['approved', 'pending', 'rejected'] as const;
export const LIFECYCLE_STATUSES = [
  'registered',
  'installed',
  'active',
  'retired',
  'replaced',
] as const;
export const CONNECTIVITY_MODES = ['not_configured', 'connected', 'non_connected'] as const;
/** The list filter: approval states first, then the life cycle of approved machines. */
export const MACHINE_STATUS_FILTERS = ['pending', 'rejected', ...LIFECYCLE_STATUSES] as const;

/** Configuration is name and value pairs (FR-MCH-004 V1 part); an empty value is never input. */
export const configurationEntrySchema = z
  .object({
    name: required(100, 'Enter a name, such as Firmware'),
    value: required(500, 'Enter a value'),
  })
  .strict();

export const newMachineComponentSchema = z
  .object({
    id: z.uuid(),
    /** The model's component it is, when it is one; otherwise a free name. */
    componentId: z.uuid().nullable().optional(),
    name: required(200, 'Enter the component name'),
    serial: text(100).nullable().optional(),
    installedAt: date.nullable().optional(),
  })
  .strict();

export const machineComponentPatchSchema = z
  .object({
    version,
    name: required(200, 'Enter the component name').optional(),
    serial: text(100).nullable().optional(),
    installedAt: date.nullable().optional(),
    /** A removed component stays in the list with its date; nothing is deleted. */
    removedAt: date.nullable().optional(),
  })
  .strict();

const serialChoice = {
  serial: serialNumber.nullable().optional(),
  /** Why there is no serial, such as "Plate missing"; exactly one of the two. */
  serialMissingReason: text(300).nullable().optional(),
};

const dates = {
  manufactureDate: date.nullable().optional(),
  deliveryDate: date.nullable().optional(),
  installationDate: date.nullable().optional(),
  activationDate: date.nullable().optional(),
};

const oneSerialChoice = (m: {
  serial?: string | null | undefined;
  serialMissingReason?: string | null | undefined;
}) => Boolean(m.serial) !== Boolean(m.serialMissingReason?.trim());

export const newMachineSchema = z
  .object({
    id: z.uuid(),
    /** The model fixes the manufacturer. */
    modelId: z.uuid(),
    ...serialChoice,
    customerId: z.uuid(),
    operatorCustomerId: z.uuid().nullable().optional(),
    /** A site of the owner or of the operator. */
    siteId: z.uuid(),
    payingCustomer: z.enum(['owner', 'operator']).default('owner'),
    ...dates,
    connectivityMode: z.enum(CONNECTIVITY_MODES).optional(),
    commercialRefs: text(500).nullable().optional(),
    /** The distributor that services it: makes the active link and gives access (D-002). */
    servicingDistributorId: z.uuid().nullable().optional(),
    /** The distributor that sold it: a record only, gives no access (D-002). */
    sellingDistributorId: z.uuid().nullable().optional(),
    configuration: z.array(configurationEntrySchema).max(100).optional(),
    components: z.array(newMachineComponentSchema).max(200).optional(),
  })
  .strict()
  .refine(oneSerialChoice, {
    message: 'Enter the serial number, or say why there is none',
    path: ['serial'],
  });
export type NewMachine = z.infer<typeof newMachineSchema>;

/** Corrections to a machine. Owner and servicing distributor change through M2-7 actions. */
export const machinePatchSchema = z
  .object({
    version,
    modelId: z.uuid().optional(),
    ...serialChoice,
    operatorCustomerId: z.uuid().nullable().optional(),
    siteId: z.uuid().optional(),
    payingCustomer: z.enum(['owner', 'operator']).optional(),
    ...dates,
    connectivityMode: z.enum(CONNECTIVITY_MODES).optional(),
    commercialRefs: text(500).nullable().optional(),
    sellingDistributorId: z.uuid().nullable().optional(),
  })
  .strict()
  .refine(
    (m) => (m.serial === undefined && m.serialMissingReason === undefined) || oneSerialChoice(m),
    { message: 'Enter the serial number, or say why there is none', path: ['serial'] },
  );

export const configurationPutSchema = z
  .object({ version, entries: z.array(configurationEntrySchema).max(100) })
  .strict()
  .refine((c) => new Set(c.entries.map((e) => e.name.toLowerCase())).size === c.entries.length, {
    message: 'Two entries have the same name',
    path: ['entries'],
  });

export const approvalSchema = z.object({ version }).strict();
export const rejectionSchema = z
  .object({ version, reason: required(500, 'Say why the machine is rejected') })
  .strict();

export const machinesQuerySchema = z
  .object({
    /** Matches the serial (spaces and case ignored), the customer or the model. */
    search: z.string().trim().max(200).optional(),
    customerId: z.uuid().optional(),
    modelId: z.uuid().optional(),
    status: z.enum(MACHINE_STATUS_FILTERS).optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();
export type MachinesQuery = z.infer<typeof machinesQuerySchema>;

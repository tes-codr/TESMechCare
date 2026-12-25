import { z } from 'zod';

// CSV import and export (M2-10, FR-CUS-004 V1 part, FR-CUS-005 V1 part, FR-ANA-002 export
// part). The column names are the file format; the same columns come out of an export, so an
// exported file can be corrected and imported again.

export const IMPORT_KINDS = ['customers', 'machines'] as const;
export type ImportKind = (typeof IMPORT_KINDS)[number];

/** At most 20 MB (also the tenant's CSV upload limit) and 5,000 data rows per file. */
export const IMPORT_MAX_ROWS = 5_000;
export const IMPORT_MAX_BYTES = 20 * 1024 * 1024;

export const CUSTOMER_COLUMNS = [
  'external_system',
  'external_id',
  'legal_name',
  'display_name',
  'gstin',
  'billing_line1',
  'billing_line2',
  'billing_city',
  'billing_state',
  'billing_pin',
  'billing_country',
  'site_name',
  'site_line1',
  'site_city',
  'site_state',
  'site_pin',
  'site_access_instructions',
  'contact_name',
  'contact_email',
  'contact_phone',
  'contact_role',
] as const;
export const CUSTOMER_REQUIRED = ['legal_name', 'site_name'] as const;

export const MACHINE_COLUMNS = [
  'external_system',
  'external_id',
  'manufacturer',
  'model',
  'variant',
  'serial_number',
  'serial_missing_reason',
  'owner_customer',
  'site_name',
  'operator_customer',
  'manufacture_date',
  'delivery_date',
  'installation_date',
  'distributor',
  'operating_hours',
  'commercial_refs',
] as const;
export const MACHINE_REQUIRED = ['model', 'owner_customer', 'site_name'] as const;

/** Row error codes, with what each means to the person fixing the file. */
export const IMPORT_ERROR_CODES = {
  missing_column: 'A required column is missing from the first row',
  unknown_column: 'The first row has a column MachineCare does not know',
  wrong_columns: 'The row has a different number of values from the first row',
  required: 'A required value is empty',
  too_long: 'The value is too long',
  invalid_format: 'The value is not in the expected form',
  invalid_gstin: 'A GSTIN has 15 letters and digits',
  invalid_email: 'The email address is not valid',
  invalid_phone: 'The phone number is not valid; include the country code',
  invalid_date: "The date is not in your company's date format",
  invalid_number: 'The value is not a number',
  conflicting_values: 'This row disagrees with an earlier row for the same record',
  duplicate_in_file: 'The same record appears twice in the file',
  ambiguous_customer: 'More than one customer matches; review them',
  unknown_customer: 'No customer matches',
  inactive_customer: 'The customer is inactive',
  unknown_site: 'The customer has no site with this name',
  unknown_manufacturer: 'No manufacturer has this name',
  unknown_model: 'The catalogue has no such model for this manufacturer',
  ambiguous_model: 'More than one model matches; give the variant',
  unknown_distributor: 'No active distributor has this name',
  serial_taken_by_other_machine: 'Another machine already has this serial number',
  out_of_scope: 'This record is outside what you may change',
  changed_in_machinecare: 'This change is made in MachineCare, not by import',
} as const;
export type ImportErrorCode = keyof typeof IMPORT_ERROR_CODES;

/** Starts a dry run of an uploaded CSV file (M2-5 upload first). */
export const startImportSchema = z.object({ id: z.uuid(), fileId: z.uuid() }).strict();
export const commitImportSchema = z.object({ version: z.number().int().positive() }).strict();

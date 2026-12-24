import { z } from 'zod';
import { V1_MODULES } from './modules.js';

// Input for the tenant endpoints (M1-10). Every object is strict: an unknown field, such as
// `status` or `modules` sent to the tenant admin's profile endpoint, is refused, never ignored.

function validTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

const phone = z
  .string()
  .trim()
  .regex(/^\+?[0-9][0-9 -]{5,19}$/, 'Enter a phone number, such as +91 98765 43210');

export const DATE_FORMATS = ['DD-MM-YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD', 'MM/DD/YYYY'] as const;

const address = z
  .object({
    line1: z.string().trim().max(200).optional(),
    line2: z.string().trim().max(200).optional(),
    city: z.string().trim().max(100).optional(),
    state: z.string().trim().max(100).optional(),
    postalCode: z.string().trim().max(20).optional(),
    country: z.string().trim().max(100).optional(),
  })
  .strict();

/** Company profile columns: the only tenant columns a tenant admin may change (D-047). */
export const profileFields = {
  name: z.string().trim().min(2).max(200),
  legalName: z.string().trim().max(300).nullable(),
  address: address.nullable(),
  timezone: z.string().refine(validTimezone, 'Unknown time zone'),
  currency: z.string().regex(/^[A-Z]{3}$/, 'Three capital letters, such as INR'),
  locale: z.string().regex(/^[a-z]{2,3}(-[A-Z]{2})?$/, 'Such as en-IN'),
  dateFormat: z.enum(DATE_FORMATS),
  servicePhone: phone.nullable(),
};

export const profilePatchSchema = z
  .object({ version: z.number().int().positive() })
  .extend(z.object(profileFields).partial().shape)
  .strict();
export type ProfilePatch = z.infer<typeof profilePatchSchema>;

/** A person's mobile number, stored as E.164 (memberships_contact_phone_format, D-072). */
export const contactPhone = z
  .string()
  .transform((value) => value.replace(/[\s()-]/g, ''))
  .pipe(
    z
      .string()
      .regex(
        /^\+[1-9][0-9]{7,14}$/,
        'Enter the number with its country code, such as +91 98765 43210',
      ),
  );

export const firstAdminSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    email: z.email().max(320),
    phone: contactPhone.nullable().optional(),
  })
  .strict();
export type FirstAdmin = z.infer<typeof firstAdminSchema>;

export const createTenantSchema = z
  .object({
    /** Made by the browser when the form opens, so a double click creates one tenant. */
    id: z.uuid(),
    name: profileFields.name,
    legalName: profileFields.legalName.optional(),
    timezone: profileFields.timezone.optional(),
    currency: profileFields.currency.optional(),
    locale: profileFields.locale.optional(),
    dateFormat: profileFields.dateFormat.optional(),
    servicePhone: profileFields.servicePhone.optional(),
    modules: z.array(z.enum(V1_MODULES)).max(V1_MODULES.length),
    firstAdmin: firstAdminSchema,
  })
  .strict();
export type CreateTenant = z.infer<typeof createTenantSchema>;

export const statusChangeSchema = z
  .object({
    status: z.enum(['active', 'suspended']),
    reason: z.string().trim().min(3, 'Give a reason').max(500),
    version: z.number().int().positive(),
  })
  .strict();

export const moduleChangeSchema = z.object({ state: z.enum(['active', 'inactive']) }).strict();

export const settingsPatchSchema = z
  .object({ settings: z.record(z.string(), z.unknown()), version: z.number().int().min(0) })
  .strict();

/** The TES admin's tenant list (M2-7 fix 2): search and paging on the server, at most 100 a page. */
export const tenantsQuerySchema = z
  .object({
    /** Matches the name or the legal name. */
    search: z.string().trim().max(200).optional(),
    status: z.enum(['active', 'suspended']).optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();
export type TenantsQuery = z.infer<typeof tenantsQuerySchema>;

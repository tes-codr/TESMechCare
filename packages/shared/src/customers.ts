import { z } from 'zod';
import { CUSTOMER_ROLES } from './roles.js';
import { contactPhone } from './tenants.js';

// Customer input (M2-4, FR-CUS-001 to FR-CUS-003, FR-CUS-005 V1 part, D-077). Strict objects:
// unknown fields are refused. New records use IDs made by the browser, so a repeated request
// adds nothing. GSTIN is not unique (D-077): its 15-character format is checked when present.

const text = (max: number) => z.string().trim().max(max);
const required = (max: number, message: string) => z.string().trim().min(1, message).max(max);
const version = z.number().int().positive();

/** GSTIN: 15 characters, upper case; spaces are removed and letters upper-cased first. */
export const gstin = z
  .string()
  .transform((v) => v.replace(/\s/g, '').toUpperCase())
  .pipe(z.string().regex(/^[0-9A-Z]{15}$/, 'A GSTIN has 15 letters and digits'));

export const addressSchema = z
  .object({
    line1: text(200).optional(),
    line2: text(200).optional(),
    city: text(100).optional(),
    state: text(100).optional(),
    postalCode: text(20).optional(),
    country: text(100).optional(),
  })
  .strict();

export const communicationPrefsSchema = z
  .object({
    email: z.boolean().optional(),
    phone: z.boolean().optional(),
    whatsapp: z.boolean().optional(),
  })
  .strict();

export const newSiteSchema = z
  .object({
    id: z.uuid(),
    name: required(200, 'Enter the site name'),
    address: addressSchema.nullable().optional(),
    timezone: text(60).nullable().optional(),
    operatingHours: text(200).nullable().optional(),
    accessInstructions: text(1000).nullable().optional(),
  })
  .strict();
export const sitePatchSchema = z
  .object({
    version,
    name: required(200, 'Enter the site name').optional(),
    address: addressSchema.nullable().optional(),
    timezone: text(60).nullable().optional(),
    operatingHours: text(200).nullable().optional(),
    accessInstructions: text(1000).nullable().optional(),
    status: z.enum(['active', 'inactive']).optional(),
  })
  .strict();

const contactFields = {
  name: required(200, 'Enter the contact’s name'),
  email: z.email().max(320).nullable().optional(),
  phone: contactPhone.nullable().optional(),
  role: text(100).nullable().optional(),
  communicationPrefs: communicationPrefsSchema.optional(),
  /** True records the time of consent (FR-NOT-004 V1 part); false clears it. */
  consent: z.boolean().optional(),
};

export const newContactSchema = z
  .object({ id: z.uuid(), siteId: z.uuid().nullable().optional(), ...contactFields })
  .strict()
  .refine((c) => Boolean(c.email) || Boolean(c.phone), {
    message: 'Give an email address or a phone number',
    path: ['email'],
  });
export const contactPatchSchema = z
  .object({
    version,
    siteId: z.uuid().nullable().optional(),
    name: contactFields.name.optional(),
    email: contactFields.email,
    phone: contactFields.phone,
    role: contactFields.role,
    communicationPrefs: contactFields.communicationPrefs,
    consent: contactFields.consent,
    status: z.enum(['active', 'inactive']).optional(),
  })
  .strict();

export const newCustomerSchema = z
  .object({
    id: z.uuid(),
    legalName: required(300, 'Enter the legal name'),
    displayName: text(200).optional(),
    taxId: gstin.nullable().optional(),
    billingAddress: addressSchema.nullable().optional(),
    communicationPrefs: communicationPrefsSchema.optional(),
    consent: z.boolean().optional(),
    /** At least one site: machines are always at a site. */
    sites: z.array(newSiteSchema).min(1, 'Add at least one site').max(50),
    contacts: z.array(newContactSchema).max(50).optional(),
  })
  .strict();
export type NewCustomer = z.infer<typeof newCustomerSchema>;

export const customerPatchSchema = z
  .object({
    version,
    legalName: required(300, 'Enter the legal name').optional(),
    displayName: text(200).optional(),
    taxId: gstin.nullable().optional(),
    billingAddress: addressSchema.nullable().optional(),
    communicationPrefs: communicationPrefsSchema.optional(),
    consent: z.boolean().optional(),
    status: z.enum(['active', 'inactive']).optional(),
  })
  .strict();

export const RELATIONSHIP_KINDS = ['owner', 'operator', 'dealer', 'service_provider'] as const;
export const newRelationshipSchema = z
  .object({
    kind: z.enum(RELATIONSHIP_KINDS),
    relatedCustomerId: z.uuid().optional(),
    distributorId: z.uuid().optional(),
  })
  .strict()
  .refine((r) => Boolean(r.relatedCustomerId) !== Boolean(r.distributorId), {
    message: 'Choose either a customer or a distributor',
    path: ['relatedCustomerId'],
  });

/** The tenant admin types the external system's name (D-077), such as tally or sap. */
export const externalIdSchema = z
  .object({
    system: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z][a-z0-9_]{0,39}$/, 'Lower-case letters, digits and _, starting with a letter'),
    externalId: required(100, 'Enter the ID'),
  })
  .strict();

export const customersQuerySchema = z
  .object({
    search: z.string().trim().max(200).optional(),
    status: z.enum(['active', 'inactive']).optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();
export type CustomersQuery = z.infer<typeof customersQuerySchema>;

/**
 * A customer's person (M2-11): registered with roles and site limits; invited with the portal
 * (M5). No sites means every site of the customer.
 */
export const customerPersonSchema = z
  .object({
    id: z.uuid(),
    name: required(200, 'Enter the name'),
    email: z.email('Enter an email address').max(320),
    phone: contactPhone.nullable().optional(),
    roles: z.array(z.enum(CUSTOMER_ROLES)).min(1, 'Choose a role').max(2),
    siteIds: z.array(z.uuid()).max(200).default([]),
    canApproveEstimates: z.boolean().optional(),
  })
  .strict();
export const customerPersonPatchSchema = z
  .object({
    version,
    roles: z.array(z.enum(CUSTOMER_ROLES)).min(1, 'Choose a role').max(2).optional(),
    siteIds: z.array(z.uuid()).max(200).optional(),
    canApproveEstimates: z.boolean().optional(),
  })
  .strict();

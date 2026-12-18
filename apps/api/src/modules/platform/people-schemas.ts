import { z } from 'zod';
import { ROLES } from '../../common/access/permissions.js';
import { contactPhone } from './tenant-schemas.js';

// Input for the people, distributor, team and org-unit endpoints (M1-11). Strict objects: an
// unknown field, such as a tenant or status sent where it is not allowed, is refused.

const role = z.enum(ROLES);
const name = z.string().trim().min(1, 'Enter a name').max(200);
export const reasonSchema = z
  .object({ reason: z.string().trim().min(3, 'Give a reason').max(500) })
  .strict();

export const newPersonSchema = z
  .object({
    /** Made by the browser when the form opens, so a double click creates one person. */
    id: z.uuid(),
    name,
    email: z.email().max(320),
    phone: contactPhone.nullable().optional(),
    roles: z.array(role).min(1, 'Choose a role').max(5),
    distributorId: z.uuid().optional(),
  })
  .strict();
export type NewPerson = z.infer<typeof newPersonSchema>;

export const personPatchSchema = z
  .object({
    version: z.number().int().positive(),
    displayName: name.optional(),
    contactEmail: z.email().max(320).optional(),
    contactPhone: contactPhone.nullable().optional(),
    distributorId: z.uuid().optional(),
  })
  .strict();
export type PersonPatch = z.infer<typeof personPatchSchema>;

export const rolesSchema = z
  .object({ roles: z.array(role).min(1, 'Choose a role').max(5) })
  .strict();

export const PERSON_STATES = [
  'not_invited',
  'invitation_sent',
  'invitation_expired',
  'invitation_cancelled',
  'active',
  'suspended',
] as const;

export const peopleQuerySchema = z
  .object({
    search: z.string().trim().max(200).optional(),
    state: z.enum(PERSON_STATES).optional(),
    kind: z.enum(['staff', 'distributor']).optional(),
    distributorId: z.uuid().optional(),
    role: role.optional(),
    page: z.coerce.number().int().min(1).max(10_000).default(1),
    pageSize: z.coerce.number().int().min(1).max(100).default(25),
  })
  .strict();
export type PeopleQuery = z.infer<typeof peopleQuerySchema>;

export const distributorSchema = z
  .object({
    name,
    contact: z
      .object({
        person: z.string().trim().max(200).optional(),
        email: z.email().max(320).optional(),
        phone: z.string().trim().max(30).optional(),
        city: z.string().trim().max(100).optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict();
export const newDistributorSchema = distributorSchema.extend({ id: z.uuid() }).strict();
export const distributorPatchSchema = distributorSchema
  .partial()
  .extend({
    version: z.number().int().positive(),
    status: z.enum(['active', 'inactive']).optional(),
    /** Required when the status changes. */
    reason: z.string().trim().min(3, 'Give a reason').max(500).optional(),
  })
  .strict();

export const newTeamSchema = z
  .object({ id: z.uuid(), name, territory: z.string().trim().max(200).nullable().optional() })
  .strict();
export const teamPatchSchema = z
  .object({
    version: z.number().int().positive(),
    name: name.optional(),
    territory: z.string().trim().max(200).nullable().optional(),
  })
  .strict();
export const teamMembersSchema = z
  .object({ membershipIds: z.array(z.uuid()).max(500), version: z.number().int().positive() })
  .strict();

export const ORG_UNIT_TYPES = ['company', 'branch', 'department'] as const;
export const newOrgUnitSchema = z
  .object({
    id: z.uuid(),
    name,
    type: z.enum(ORG_UNIT_TYPES),
    parentId: z.uuid().nullable().optional(),
  })
  .strict();
export const orgUnitPatchSchema = z
  .object({
    version: z.number().int().positive(),
    name: name.optional(),
    type: z.enum(ORG_UNIT_TYPES).optional(),
    parentId: z.uuid().nullable().optional(),
  })
  .strict();

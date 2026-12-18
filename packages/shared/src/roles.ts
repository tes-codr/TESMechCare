// The fixed roles (D-003, BRD 5, D-068), shared by the API's permission map and the web forms.
// Code checks permissions, never role names; these lists only say which roles exist and which
// kind of membership each one suits. Customer roles return in M2-11 with customer memberships.

export const STAFF_ROLES = [
  'tenant_admin',
  'management',
  'service_manager',
  'contract_manager',
  'engineer',
] as const;
export const DISTRIBUTOR_ROLES = ['distributor_admin', 'distributor_engineer'] as const;
export const ROLES = [...STAFF_ROLES, ...DISTRIBUTOR_ROLES] as const;
export type Role = (typeof ROLES)[number];

// The fixed roles (D-003, BRD 5, D-068), shared by the API's permission map and the web forms.
// Code checks permissions, never role names; these lists only say which roles exist and which
// kind of membership each one suits. Customer roles (M2-11) belong to customer memberships,
// which hold no tenant-screen permissions; their portal arrives in M5.

export const STAFF_ROLES = [
  'tenant_admin',
  'management',
  'service_manager',
  'contract_manager',
  'engineer',
] as const;
export const DISTRIBUTOR_ROLES = ['distributor_admin', 'distributor_engineer'] as const;
/** A customer's people (M2-11): data and roles now, sign-in with the portal in M5. */
export const CUSTOMER_ROLES = ['customer_admin', 'customer_user'] as const;
export type CustomerRole = (typeof CUSTOMER_ROLES)[number];
export const ROLES = [...STAFF_ROLES, ...DISTRIBUTOR_ROLES] as const;
export type Role = (typeof ROLES)[number];

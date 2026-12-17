// Role names in plain words, and which roles a person's permissions let them give. The API
// decides who may give which role (canAssignRole); this only chooses what the forms offer.

export const STAFF_ROLES = [
  'tenant_admin',
  'management',
  'service_manager',
  'contract_manager',
  'engineer',
] as const;
export const DISTRIBUTOR_ROLES = ['distributor_admin', 'distributor_engineer'] as const;

export const ROLE_LABEL: Record<string, string> = {
  tenant_admin: 'Administrator',
  management: 'Management',
  service_manager: 'Service manager',
  contract_manager: 'Contract manager',
  engineer: 'Engineer',
  distributor_admin: 'Distributor administrator',
  distributor_engineer: 'Distributor engineer',
};

/** Roles that need a mobile phone (D-072). */
export const ENGINEER_ROLES: readonly string[] = ['engineer', 'distributor_engineer'];

export function assignableRoles(permissions: readonly string[]): string[] {
  return [
    ...(permissions.includes('roles.assign_staff') ? STAFF_ROLES : []),
    ...(permissions.includes('roles.assign_distributor') ? DISTRIBUTOR_ROLES : []),
  ];
}

export const isDistributorRole = (role: string) =>
  (DISTRIBUTOR_ROLES as readonly string[]).includes(role);

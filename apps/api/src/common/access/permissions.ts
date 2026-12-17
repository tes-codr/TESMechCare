// Fixed roles and the role-to-permission map (D-003, BRD 5, D-068). Code checks permissions,
// never role names; a membership may hold several roles. Anything not listed is denied: an
// unknown role, a role with no permissions, an unknown permission, or no roles at all.
// Record scope (own distributor, assigned work) is applied separately by AccessScope (4.2).
// Each later task adds the permissions for its own area.

export const STAFF_ROLES = [
  'tenant_admin',
  'management',
  'service_manager',
  'contract_manager',
  'engineer',
] as const;
export const DISTRIBUTOR_ROLES = ['distributor_admin', 'distributor_engineer'] as const;
// Customer roles return in M2 with customer memberships (D-062).
export const ROLES = [...STAFF_ROLES, ...DISTRIBUTOR_ROLES] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'tenant.profile.view',
  'tenant.profile.edit',
  'tenant.settings.view',
  'tenant.settings.edit',
  'tenant.modules.view',
  'tenant.file_controls.view',
  'memberships.view',
  'memberships.invite',
  'memberships.edit',
  'memberships.suspend',
  'roles.assign_staff',
  'roles.assign_distributor',
  'distributors.view',
  'distributors.manage',
  'teams.view',
  'teams.manage',
  'org_units.view',
  'org_units.manage',
  'audit.view',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const STAFF_READ: readonly Permission[] = [
  'tenant.profile.view',
  'tenant.settings.view',
  'tenant.modules.view',
  'memberships.view',
  'distributors.view',
  'teams.view',
  'org_units.view',
];

export const ROLE_PERMISSIONS: Readonly<Record<Role, readonly Permission[]>> = {
  tenant_admin: PERMISSIONS,
  management: STAFF_READ,
  service_manager: STAFF_READ,
  contract_manager: STAFF_READ,
  engineer: ['tenant.profile.view'],
  // Within their own distributor only (AccessScope); never staff roles.
  distributor_admin: [
    'tenant.profile.view',
    'memberships.view',
    'memberships.invite',
    'memberships.edit',
    'memberships.suspend',
    'roles.assign_distributor',
  ],
  distributor_engineer: ['tenant.profile.view'],
};

type PermissionMap = Readonly<Record<string, readonly string[]>>;

/** True only if at least one listed role explicitly grants the permission. */
export function hasPermission(
  roles: readonly string[],
  permission: string,
  map: PermissionMap = ROLE_PERMISSIONS,
): boolean {
  return roles.some((role) => Object.hasOwn(map, role) && (map[role] ?? []).includes(permission));
}

/** All permissions the roles grant together, for the session payload and the web app. */
export function permissionsOf(
  roles: readonly string[],
  map: PermissionMap = ROLE_PERMISSIONS,
): Permission[] {
  return PERMISSIONS.filter((permission) => hasPermission(roles, permission, map));
}

/** Whether these roles may give `role` to someone (BRD 5, M1-11 rule). Unknown roles: never. */
export function canAssignRole(roles: readonly string[], role: string): boolean {
  if ((STAFF_ROLES as readonly string[]).includes(role)) {
    return hasPermission(roles, 'roles.assign_staff');
  }
  if ((DISTRIBUTOR_ROLES as readonly string[]).includes(role)) {
    return hasPermission(roles, 'roles.assign_distributor');
  }
  return false;
}

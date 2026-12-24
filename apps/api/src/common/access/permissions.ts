// Fixed roles and the role-to-permission map (D-003, BRD 5, D-068). Code checks permissions,
// never role names; a membership may hold several roles, whose permissions add together.
// Anything not listed is denied: an unknown role, a role with no permissions, an unknown
// permission, or no roles at all. Record scope (own distributor, assigned work) is applied
// separately by AccessScope (4.2). Each later task adds the permissions for its own area.
//
// TES admin (platform) permissions are a separate list, granted only to an active TES admin
// from platform_admins, never from a membership role. A tenant session holds only tenant
// permissions and a TES admin session only platform permissions (require-permission.ts).

import {
  CUSTOMER_ROLES,
  DISTRIBUTOR_ROLES,
  ROLES,
  type Role,
  STAFF_ROLES,
} from '@machinecare/shared';

export { CUSTOMER_ROLES, DISTRIBUTOR_ROLES, ROLES, STAFF_ROLES, type Role };

/**
 * The role a tenant must always keep one active holder of (M1-11 rule 4). A rule about the
 * data, not a permission check: permissions still come from the map below.
 */
export const ADMIN_ROLE: Role = 'tenant_admin';

/**
 * Field staff: files they upload are labelled `engineer` (files.uploader_kind). A label on the
 * data, not a permission check.
 */
export const ENGINEER_ROLE: Role = 'engineer';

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
  /** Reactivating a suspended membership: tenant admin only (M1-11 rule 6). */
  'memberships.reactivate',
  /** Moving a membership to another distributor, or between staff and distributor: tenant admin only. */
  'memberships.change_distributor',
  'roles.assign_staff',
  'roles.assign_distributor',
  /** M2-11: give a customer's people the customer roles. Tenant admin only; later customer admins (M5). */
  'roles.assign_customer',
  'distributors.view',
  'distributors.manage',
  'teams.view',
  'teams.manage',
  'org_units.view',
  'org_units.manage',
  'audit.view',
  /** M2-3: manufacturers, models, components, reading parameters. */
  'catalogue.view',
  'catalogue.manage',
  /** M2-4: customers, sites, contacts, relationships and external IDs. */
  'customers.view',
  'customers.manage',
  /** M2-5: upload files (attach them where the person may change the record). Customers from M5. */
  'files.upload',
  /** M2-6: open machine records, within the caller's machine scope (machine-scope.ts). */
  'machines.view',
  /**
   * M2-6: the machine scope is every machine of the caller's organisation (the tenant, or the
   * distributor's linked machines). Without it, only machines on assigned work (4.2), which
   * arrives with work orders in M3: until then, none.
   */
  'machines.browse',
  /** M2-6: register and correct machines; distributor admins only their own pending or rejected ones. */
  'machines.manage',
  /** M2-6: approve or reject machines registered by a distributor (D-077). */
  'machines.approve',
  /**
   * M2-7: owner, operator, paying customer and distributor changes, replace and retire, and
   * cancelling a waiting change. Tenant admin and service manager only; never distributors.
   */
  'machines.transfer',
  /**
   * M2-8: record readings on machines in scope. Engineers hold it, but have no machines in scope
   * until work orders (M3), so in M2 staff record readings.
   */
  'readings.record',
  /** M2-8: accept or reject readings waiting for review; never one's own. */
  'readings.review',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const STAFF_READ: readonly Permission[] = [
  'tenant.profile.view',
  'catalogue.view',
  'customers.view',
  'files.upload',
  'machines.view',
  'machines.browse',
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
  // Service and contract managers keep customer records up to date (M2-4). Machines are
  // registered and approved by the tenant admin and service managers only (M2-6, D-077).
  service_manager: [
    ...STAFF_READ,
    'customers.manage',
    'machines.manage',
    'machines.approve',
    'machines.transfer',
    'readings.record',
    'readings.review',
  ],
  contract_manager: [...STAFF_READ, 'customers.manage'],
  // Engineers see only machines on their assigned work (4.2): none before M3.
  engineer: [
    'tenant.profile.view',
    'catalogue.view',
    'files.upload',
    'machines.view',
    'readings.record',
  ],
  // Within their own distributor only (AccessScope); never staff roles, never distributor_id.
  // Editable fields: display name, contact email, distributor roles and status (M1-11).
  distributor_admin: [
    'tenant.profile.view',
    'memberships.view',
    'memberships.invite',
    'memberships.edit',
    'memberships.suspend',
    'roles.assign_distributor',
    'catalogue.view',
    // Within their scope: customers they created, and those of their linked machines (4.2).
    'customers.view',
    'customers.manage',
    'files.upload',
    // Machines linked to their distributor; they register machines that wait for approval and
    // change only their own pending or rejected ones (M2-6).
    'machines.view',
    'machines.browse',
    'machines.manage',
  ],
  // Catalogue read only for distributor users (M2-3); machines on assigned work only (M2-6).
  distributor_engineer: ['tenant.profile.view', 'catalogue.view', 'files.upload', 'machines.view'],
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

/** TES admin permissions, for the tasks that build them: M1-7 (MFA), M1-10 (tenants), M1-12 (audit). */
export const PLATFORM_PERMISSIONS = [
  // M1-7: reset a tenant admin's MFA after an identity check; approve another TES admin's reset.
  'platform.mfa_reset.request',
  'platform.mfa_reset.approve',
  // M1-10: tenants, modules and platform settings.
  'platform.tenants.view',
  'platform.tenants.create',
  'platform.tenants.edit',
  'platform.tenants.suspend',
  'platform.modules.manage',
  'platform.settings.view',
  'platform.settings.edit',
  // M1-12: platform audit list, and a tenant's audit with a reason.
  'platform.audit.view',
  'platform.tenant_audit.read',
] as const;
export type PlatformPermission = (typeof PLATFORM_PERMISSIONS)[number];

/**
 * Platform permissions of a person. Only an active TES admin (platform_admins, read on every
 * request) has any; there are no platform roles, so membership roles can never be passed in.
 */
export function platformPermissionsOf(isActiveTesAdmin: boolean): PlatformPermission[] {
  return isActiveTesAdmin === true ? [...PLATFORM_PERMISSIONS] : [];
}

/** Whether these roles may give `role` to someone (BRD 5, M1-11 rule). Unknown roles: never. */
export function canAssignRole(roles: readonly string[], role: string): boolean {
  if ((STAFF_ROLES as readonly string[]).includes(role)) {
    return hasPermission(roles, 'roles.assign_staff');
  }
  if ((DISTRIBUTOR_ROLES as readonly string[]).includes(role)) {
    return hasPermission(roles, 'roles.assign_distributor');
  }
  if ((CUSTOMER_ROLES as readonly string[]).includes(role)) {
    return hasPermission(roles, 'roles.assign_customer');
  }
  return false;
}

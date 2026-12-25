import 'reflect-metadata';
import { type ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { describe, expect, it } from 'vitest';
import {
  DISTRIBUTOR_ROLES,
  PERMISSIONS,
  ROLES,
  ROLE_PERMISSIONS,
  STAFF_ROLES,
  PLATFORM_PERMISSIONS,
  canAssignRole,
  hasPermission,
  permissionsOf,
  platformPermissionsOf,
} from './permissions.js';
import {
  PermissionGuard,
  PlatformPermissionGuard,
  type RequestAccess,
  RequirePermission,
  RequirePlatformPermission,
} from './require-permission.js';

// D-003, D-068, BRD 5: role-to-permission map; anything not listed is denied (M1-5 b).

describe('D-003 role-to-permission map', () => {
  it('lists every role and only known permissions', () => {
    expect(Object.keys(ROLE_PERMISSIONS).sort()).toEqual([...ROLES].sort());
    const known = new Set<string>(PERMISSIONS);
    for (const granted of Object.values(ROLE_PERMISSIONS)) {
      expect(granted.filter((p) => !known.has(p))).toEqual([]);
    }
  });

  it('grants a listed permission', () => {
    expect(hasPermission(['tenant_admin'], 'tenant.settings.edit')).toBe(true);
    expect(hasPermission(['management'], 'memberships.view')).toBe(true);
  });

  it('denies a permission the role does not list', () => {
    expect(hasPermission(['management'], 'tenant.settings.edit')).toBe(false);
    expect(hasPermission(['engineer'], 'memberships.view')).toBe(false);
    expect(hasPermission(['distributor_admin'], 'roles.assign_staff')).toBe(false);
  });

  it('denies a role with no listed permission', () => {
    const map = { ...ROLE_PERMISSIONS, engineer: [] };
    expect(hasPermission(['engineer'], 'tenant.profile.view', map)).toBe(false);
    expect(permissionsOf(['engineer'], map)).toEqual([]);
  });

  it('denies an unknown role, including object property names', () => {
    for (const role of ['customer_admin', 'TENANT_ADMIN', 'constructor', '__proto__', 'toString']) {
      expect(hasPermission([role], 'tenant.profile.view')).toBe(false);
    }
  });

  it('denies an unknown permission and an empty role list', () => {
    expect(hasPermission(['tenant_admin'], 'tenant.delete')).toBe(false);
    expect(hasPermission([], 'tenant.profile.view')).toBe(false);
  });

  it('combines the permissions of several roles', () => {
    expect(permissionsOf(['engineer', 'distributor_admin'])).toContain('memberships.invite');
    // M2-3: engineers also read the catalogue; M2-6: machines on their assigned work.
    expect(permissionsOf(['engineer'])).toEqual([
      'tenant.profile.view',
      'catalogue.view',
      'files.upload',
      'machines.view',
      'readings.record',
    ]);
  });

  it('M2-6, M2-7 (D-077, D-078): who may view, browse, register, approve and transfer machines', () => {
    const holders = (permission: string) =>
      [...STAFF_ROLES, ...DISTRIBUTOR_ROLES].filter((role) => hasPermission([role], permission));
    expect(holders('machines.view').sort()).toEqual(
      [...STAFF_ROLES, ...DISTRIBUTOR_ROLES].slice().sort(),
    );
    expect(holders('machines.browse').sort()).toEqual([
      'contract_manager',
      'distributor_admin',
      'management',
      'service_manager',
      'tenant_admin',
    ]);
    expect(holders('machines.manage').sort()).toEqual([
      'distributor_admin',
      'service_manager',
      'tenant_admin',
    ]);
    expect(holders('machines.approve').sort()).toEqual(['service_manager', 'tenant_admin']);
    // M2-7 rule 1: ownership changes, replace and retire; never distributors.
    expect(holders('machines.transfer').sort()).toEqual(['service_manager', 'tenant_admin']);
    // M2-11 rule 1: only the tenant admin gives customer roles; distributors never.
    expect(holders('roles.assign_customer')).toEqual(['tenant_admin']);
    expect(canAssignRole(['tenant_admin'], 'customer_admin')).toBe(true);
    expect(canAssignRole(['distributor_admin'], 'customer_user')).toBe(false);
    expect(canAssignRole(['service_manager'], 'customer_user')).toBe(false);
    // M2-8 rule 3: reviewers; engineers record readings but have no machines until M3.
    expect(holders('readings.review').sort()).toEqual(['service_manager', 'tenant_admin']);
    expect(holders('readings.record').sort()).toEqual([
      'engineer',
      'service_manager',
      'tenant_admin',
    ]);
  });

  it('lets only the right roles give each role', () => {
    for (const role of [...STAFF_ROLES, ...DISTRIBUTOR_ROLES]) {
      expect(canAssignRole(['tenant_admin'], role)).toBe(true);
    }
    expect(STAFF_ROLES.some((role) => canAssignRole(['distributor_admin'], role))).toBe(false);
    expect(DISTRIBUTOR_ROLES.every((role) => canAssignRole(['distributor_admin'], role))).toBe(
      true,
    );
    expect(canAssignRole(['management'], 'engineer')).toBe(false);
    // M2-11: customer roles exist now; the tenant admin gives them (roles.assign_customer).
    expect(canAssignRole(['tenant_admin'], 'customer_admin')).toBe(true);
    expect(canAssignRole(['tenant_admin'], 'site_supervisor')).toBe(false);
  });
});

describe('D-068 additions', () => {
  it('only tenant_admin can move a membership to another distributor', () => {
    const holders = ROLES.filter((role) => hasPermission([role], 'memberships.change_distributor'));
    expect(holders).toEqual(['tenant_admin']);
  });

  it('several roles add their permissions together', () => {
    const combined = permissionsOf(['engineer', 'distributor_admin']);
    for (const permission of [
      ...permissionsOf(['engineer']),
      ...permissionsOf(['distributor_admin']),
    ]) {
      expect(combined).toContain(permission);
    }
  });

  it('platform permissions come only from being an active TES admin, never from a role', () => {
    expect(platformPermissionsOf(true)).toEqual([...PLATFORM_PERMISSIONS]);
    expect(platformPermissionsOf(false)).toEqual([]);
    // No tenant permission is a platform permission, and no role grants a platform one.
    const tenant = new Set<string>(PERMISSIONS);
    expect(PLATFORM_PERMISSIONS.filter((p) => tenant.has(p))).toEqual([]);
    for (const role of ROLES) {
      expect(PLATFORM_PERMISSIONS.some((p) => hasPermission([role], p))).toBe(false);
    }
  });

  it('starts with the permissions M1-7, M1-10 and M1-12 need', () => {
    expect([...PLATFORM_PERMISSIONS].sort()).toEqual(
      [
        'platform.audit.view',
        'platform.mfa_reset.approve',
        'platform.mfa_reset.request',
        'platform.modules.manage',
        'platform.settings.edit',
        'platform.settings.view',
        'platform.tenant_audit.read',
        'platform.tenants.create',
        'platform.tenants.edit',
        'platform.tenants.suspend',
        'platform.tenants.view',
      ].sort(),
    );
  });
});

describe('permission guards (pipeline step 4, D-068)', () => {
  class Probe {
    @RequirePermission('tenant.settings.edit')
    edit(): void {}
    @RequirePlatformPermission('platform.tenants.create')
    createTenant(): void {}
    open(): void {}
  }

  const tenant = (roles: string[]): RequestAccess => ({
    kind: 'tenant',
    tenantId: 't-1',
    membershipId: 'm-1',
    roles,
  });
  const tesAdmin = (activeTesAdmin = true): RequestAccess => ({
    kind: 'platform',
    userId: 'u-1',
    activeTesAdmin,
  });
  const contextFor = (handler: () => void, access?: RequestAccess) =>
    ({
      getHandler: () => handler,
      getClass: () => Probe,
      switchToHttp: () => ({ getRequest: () => ({ access }) }),
    }) as unknown as ExecutionContext;

  const tenantGuard = new PermissionGuard(new Reflector());
  const platformGuard = new PlatformPermissionGuard(new Reflector());

  it('a tenant session with the permission passes the tenant guard', () => {
    expect(
      tenantGuard.canActivate(contextFor(Probe.prototype.edit, tenant(['tenant_admin']))),
    ).toBe(true);
  });

  it('refuses a role without it, and a request with no session', () => {
    expect(() =>
      tenantGuard.canActivate(contextFor(Probe.prototype.edit, tenant(['management']))),
    ).toThrow(ForbiddenException);
    expect(() => tenantGuard.canActivate(contextFor(Probe.prototype.edit))).toThrow(
      ForbiddenException,
    );
  });

  it('a TES admin session has no tenant permissions', () => {
    expect(() => tenantGuard.canActivate(contextFor(Probe.prototype.edit, tesAdmin()))).toThrow(
      ForbiddenException,
    );
  });

  it('a tenant session has no platform permissions, even as tenant admin', () => {
    expect(() =>
      platformGuard.canActivate(contextFor(Probe.prototype.createTenant, tenant(['tenant_admin']))),
    ).toThrow(ForbiddenException);
  });

  it('an active TES admin passes the platform guard; an inactive one does not', () => {
    expect(platformGuard.canActivate(contextFor(Probe.prototype.createTenant, tesAdmin()))).toBe(
      true,
    );
    expect(() =>
      platformGuard.canActivate(contextFor(Probe.prototype.createTenant, tesAdmin(false))),
    ).toThrow(ForbiddenException);
    expect(() => platformGuard.canActivate(contextFor(Probe.prototype.createTenant))).toThrow(
      ForbiddenException,
    );
  });

  it('each guard leaves endpoints without its own permission to the other steps', () => {
    expect(tenantGuard.canActivate(contextFor(Probe.prototype.open))).toBe(true);
    expect(platformGuard.canActivate(contextFor(Probe.prototype.open))).toBe(true);
    expect(tenantGuard.canActivate(contextFor(Probe.prototype.createTenant, tesAdmin()))).toBe(
      true,
    );
    expect(
      platformGuard.canActivate(contextFor(Probe.prototype.edit, tenant(['tenant_admin']))),
    ).toBe(true);
  });
});

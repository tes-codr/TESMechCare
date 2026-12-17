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
  canAssignRole,
  hasPermission,
  permissionsOf,
} from './permissions.js';
import { PermissionGuard, RequirePermission } from './require-permission.js';

// D-003, BRD 5: role-to-permission map; anything not listed is denied (M1-5 b).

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
    expect(permissionsOf(['engineer'])).toEqual(['tenant.profile.view']);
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
    expect(canAssignRole(['tenant_admin'], 'customer_admin')).toBe(false);
  });
});

describe('PermissionGuard (pipeline step 4)', () => {
  class Probe {
    @RequirePermission('tenant.settings.edit')
    edit(): void {}
    open(): void {}
  }

  const contextFor = (handler: () => void, access?: { roles: string[] }) =>
    ({
      getHandler: () => handler,
      getClass: () => Probe,
      switchToHttp: () => ({ getRequest: () => ({ access }) }),
    }) as unknown as ExecutionContext;

  const guard = new PermissionGuard(new Reflector());

  it('allows a role that has the declared permission', () => {
    expect(guard.canActivate(contextFor(Probe.prototype.edit, { roles: ['tenant_admin'] }))).toBe(
      true,
    );
  });

  it('refuses a role without it, and a request with no access context', () => {
    expect(() =>
      guard.canActivate(contextFor(Probe.prototype.edit, { roles: ['management'] })),
    ).toThrow(ForbiddenException);
    expect(() => guard.canActivate(contextFor(Probe.prototype.edit))).toThrow(ForbiddenException);
  });

  it('leaves an endpoint without a declared permission to the other steps', () => {
    expect(guard.canActivate(contextFor(Probe.prototype.open))).toBe(true);
  });
});

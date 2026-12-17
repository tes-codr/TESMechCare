import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import {
  type Permission,
  type PlatformPermission,
  hasPermission,
  platformPermissionsOf,
} from './permissions.js';

// Request pipeline step 4 (architecture 4.1): an endpoint declares its permission and a guard
// checks it. The session step (M1-6) sets `request.access` from the database on every request:
// either a tenant session (the active membership's roles) or a TES admin session (from
// platform_admins), never both (D-068). Tenant permissions need a tenant session; platform
// permissions need a TES admin session. Without the right session or permission, refused.

export const PERMISSION_METADATA = 'machinecare:permission';
export const PLATFORM_PERMISSION_METADATA = 'machinecare:platform-permission';

export const RequirePermission = (permission: Permission) =>
  SetMetadata(PERMISSION_METADATA, permission);

export const RequirePlatformPermission = (permission: PlatformPermission) =>
  SetMetadata(PLATFORM_PERMISSION_METADATA, permission);

/** Set on the request by the session step (M1-6); roles and status are never cached in the session. */
export type RequestAccess =
  | { kind: 'tenant'; tenantId: string; membershipId: string; roles: readonly string[] }
  | { kind: 'platform'; userId: string; activeTesAdmin: boolean };

type AccessRequest = { access?: RequestAccess };

function refuse(): never {
  throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Permission denied' });
}

function declared<T>(reflector: Reflector, key: string, context: ExecutionContext): T | undefined {
  return reflector.getAllAndOverride<T | undefined>(key, [
    context.getHandler(),
    context.getClass(),
  ]);
}

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const permission = declared<Permission>(this.reflector, PERMISSION_METADATA, context);
    if (permission === undefined) return true;
    const access = context.switchToHttp().getRequest<AccessRequest>().access;
    if (access?.kind !== 'tenant' || !hasPermission(access.roles, permission)) refuse();
    return true;
  }
}

@Injectable()
export class PlatformPermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const permission = declared<PlatformPermission>(
      this.reflector,
      PLATFORM_PERMISSION_METADATA,
      context,
    );
    if (permission === undefined) return true;
    const access = context.switchToHttp().getRequest<AccessRequest>().access;
    if (
      access?.kind !== 'platform' ||
      !platformPermissionsOf(access.activeTesAdmin).includes(permission)
    ) {
      refuse();
    }
    return true;
  }
}

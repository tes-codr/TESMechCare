import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { type Permission, hasPermission } from './permissions.js';

// Request pipeline step 4 (architecture 4.1): an endpoint declares its permission and the guard
// checks it against the roles of the session's membership. The session (M1-6) sets
// `request.access`; without it, or without the permission, the request is refused.

export const PERMISSION_METADATA = 'machinecare:permission';

export const RequirePermission = (permission: Permission) =>
  SetMetadata(PERMISSION_METADATA, permission);

/** Set on the request by the session step (M1-6). */
export interface RequestAccess {
  roles: readonly string[];
}

@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const permission = this.reflector.getAllAndOverride<Permission | undefined>(
      PERMISSION_METADATA,
      [context.getHandler(), context.getClass()],
    );
    if (permission === undefined) return true;
    const access = context.switchToHttp().getRequest<{ access?: RequestAccess }>().access;
    if (!access || !hasPermission(access.roles, permission)) {
      throw new ForbiddenException({ code: 'PERMISSION_DENIED', message: 'Permission denied' });
    }
    return true;
  }
}

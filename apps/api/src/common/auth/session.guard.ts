import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { RequestAccess } from '../access/require-permission.js';
import { AppError } from '../errors/app-error.js';
import { AuthService, type RequestAuth } from './auth.service.js';
import { SESSION_COOKIE, parseCookies } from './cookies.js';
import { TOKEN_FORMAT } from './tokens.js';

// Request pipeline steps 1 and 2 (architecture 4.1), for every route: the session from its
// cookie, then the tenant from the session only, never from request input. Routes are closed
// unless marked: @Public() needs no session; @AllowWithoutTenant() needs a session but no
// tenant (account and tenant-choice routes). Every other route needs a tenant or TES admin
// session, and its permission is then checked by the permission guards.

export const PUBLIC_ROUTE = 'machinecare:public';
export const WITHOUT_TENANT_ROUTE = 'machinecare:without-tenant';
export const Public = () => SetMetadata(PUBLIC_ROUTE, true);
export const AllowWithoutTenant = () => SetMetadata(WITHOUT_TENANT_ROUTE, true);

export interface AuthenticatedRequest {
  headers: Record<string, string | string[] | undefined>;
  auth?: RequestAuth;
  access?: RequestAccess;
}

export function sessionTokenFrom(
  request: Pick<AuthenticatedRequest, 'headers'>,
): string | undefined {
  const cookie = request.headers['cookie'];
  const token = parseCookies(Array.isArray(cookie) ? cookie.join('; ') : cookie).get(
    SESSION_COOKIE,
  );
  return token !== undefined && TOKEN_FORMAT.test(token) ? token : undefined;
}

@Injectable()
export class SessionGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    @Inject(AuthService) private readonly auth: AuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, targets)) return true;

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    const token = sessionTokenFrom(request);
    const auth = token ? await this.auth.resolve(token) : undefined;
    if (!auth) throw new AppError('UNAUTHENTICATED', 'Sign in to continue');
    request.auth = auth;
    if (auth.access) request.access = auth.access;

    if (!auth.access && !this.reflector.getAllAndOverride<boolean>(WITHOUT_TENANT_ROUTE, targets)) {
      throw new AppError('TENANT_NOT_CHOSEN', 'Choose an organisation first');
    }
    return true;
  }
}

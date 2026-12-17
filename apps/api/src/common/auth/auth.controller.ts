import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { z } from 'zod';
import type { RequestWithId } from '../errors/request-id.js';
import { AuthService, type RequestAuth } from './auth.service.js';
import {
  DEVICE_COOKIE,
  DEVICE_COOKIE_SECONDS,
  SESSION_COOKIE,
  clearCookieHeader,
  cookieHeader,
  parseCookies,
} from './cookies.js';
import {
  AllowWithoutTenant,
  type AuthenticatedRequest,
  Public,
  sessionTokenFrom,
} from './session.guard.js';
import { TOKEN_FORMAT } from './tokens.js';
import { Core } from '../access/modules.js';

// Auth endpoints (architecture 5). Inputs are validated with Zod; the tenant is never taken
// from input. Bodies are never logged.

const signInBody = z.object({
  email: z.string().min(1).max(320),
  password: z.string().min(1).max(1_024),
});
const switchBody = z.object({ membershipId: z.uuid() });
const reauthBody = z.object({ password: z.string().min(1).max(1_024) });
const changePasswordBody = z.object({
  currentPassword: z.string().min(1).max(1_024),
  newPassword: z.string().max(1_024),
});

type Request = AuthenticatedRequest & RequestWithId & { ip?: string };
interface CookieResponse {
  setHeader(name: string, value: string | string[]): void;
}

const signedIn = (request: Request): RequestAuth => {
  if (!request.auth) throw new Error('SessionGuard did not run');
  return request.auth;
};
const requestId = (request: Request): string => request.requestId ?? 'unknown';
/** IPv4 clients reached over IPv6 sockets appear as ::ffff:a.b.c.d; store and count them plainly. */
export const clientIp = (ip: string | undefined): string | null =>
  ip === undefined ? null : ip.replace(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/, '$1');

@Controller('auth')
@Core()
export class AuthController {
  constructor(@Inject(AuthService) private readonly auth: AuthService) {}

  @Post('sign-in')
  @Public()
  @HttpCode(200)
  async signIn(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: CookieResponse,
  ) {
    const { email, password } = signInBody.parse(body);
    const deviceCookie = parseCookies(
      Array.isArray(request.headers['cookie'])
        ? request.headers['cookie'].join('; ')
        : request.headers['cookie'],
    ).get(DEVICE_COOKIE);
    const userAgent = request.headers['user-agent'];
    const result = await this.auth.signIn({
      email,
      password,
      ip: clientIp(request.ip),
      userAgent: typeof userAgent === 'string' ? userAgent : null,
      sessionToken: sessionTokenFrom(request),
      deviceToken:
        deviceCookie !== undefined && TOKEN_FORMAT.test(deviceCookie) ? deviceCookie : undefined,
      requestId: requestId(request),
    });
    const cookies = [
      cookieHeader(SESSION_COOKIE, result.sessionToken, result.sessionMaxAgeSeconds),
    ];
    if (result.deviceToken)
      cookies.push(cookieHeader(DEVICE_COOKIE, result.deviceToken, DEVICE_COOKIE_SECONDS));
    response.setHeader('Set-Cookie', cookies);
    return { next: result.next };
  }

  @Post('sign-out')
  @AllowWithoutTenant()
  @HttpCode(204)
  async signOut(
    @Req() request: Request,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<void> {
    await this.auth.signOut(signedIn(request), requestId(request));
    response.setHeader('Set-Cookie', clearCookieHeader(SESSION_COOKIE));
  }

  @Get('me')
  @AllowWithoutTenant()
  me(@Req() request: Request) {
    return this.auth.me(signedIn(request));
  }

  @Post('switch-tenant')
  @AllowWithoutTenant()
  @HttpCode(204)
  async switchTenant(@Body() body: unknown, @Req() request: Request): Promise<void> {
    const { membershipId } = switchBody.parse(body);
    await this.auth.switchTenant(signedIn(request), membershipId, requestId(request));
  }

  @Post('reauthenticate')
  @AllowWithoutTenant()
  @HttpCode(204)
  async reauthenticate(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<void> {
    const { password } = reauthBody.parse(body);
    const auth = signedIn(request);
    const token = await this.auth.reauthenticate(
      auth,
      password,
      clientIp(request.ip),
      requestId(request),
    );
    const remaining = (auth.absoluteExpiresAt.getTime() - Date.now()) / 1_000;
    response.setHeader('Set-Cookie', cookieHeader(SESSION_COOKIE, token, remaining));
  }

  @Post('password/change')
  @AllowWithoutTenant()
  @HttpCode(204)
  async changePassword(
    @Body() body: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<void> {
    const { currentPassword, newPassword } = changePasswordBody.parse(body);
    await this.auth.changePassword(
      signedIn(request),
      currentPassword,
      newPassword,
      clientIp(request.ip),
      requestId(request),
    );
    response.setHeader('Set-Cookie', clearCookieHeader(SESSION_COOKIE));
  }

  @Get('sessions')
  @AllowWithoutTenant()
  sessions(@Req() request: Request) {
    return this.auth.listSessions(signedIn(request));
  }

  @Delete('sessions/:id')
  @AllowWithoutTenant()
  @HttpCode(204)
  async revokeSession(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() request: Request,
    @Res({ passthrough: true }) response: CookieResponse,
  ): Promise<void> {
    const wasCurrent = await this.auth.revokeSession(signedIn(request), id, requestId(request));
    if (wasCurrent) response.setHeader('Set-Cookie', clearCookieHeader(SESSION_COOKIE));
  }
}

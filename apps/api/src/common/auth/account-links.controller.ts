import { Body, Controller, HttpCode, Inject, Post, Req } from '@nestjs/common';
import { z } from 'zod';
import type { RequestWithId } from '../errors/request-id.js';
import { AccountLinksService } from './account-links.service.js';
import { clientIp } from './auth.controller.js';
import { type AuthenticatedRequest, Public, sessionTokenFrom } from './session.guard.js';

// Link endpoints (M1-8, architecture 5). Tokens arrive only in POST bodies, never in a path or
// query string. Opening a link in a browser changes nothing: these endpoints are POST only,
// called by the page after it has read the token from the URL fragment. A session, if any, is
// read from its cookie; none is required.

const token = z.string().min(1).max(200);
const forgotBody = z.object({ email: z.string().min(1).max(320) });
const resetBody = z.object({ token, newPassword: z.string().max(1_024) });
const inspectBody = z.object({ token });
const acceptBody = z.object({
  token,
  name: z.string().max(1_024).optional(),
  password: z.string().max(1_024).optional(),
});

type Request = AuthenticatedRequest & RequestWithId & { ip?: string };
const requestId = (request: Request) => request.requestId ?? 'unknown';

@Controller('auth')
@Public()
export class AccountLinksController {
  constructor(@Inject(AccountLinksService) private readonly links: AccountLinksService) {}

  @Post('password/forgot')
  @HttpCode(202)
  async forgot(@Body() body: unknown, @Req() request: Request): Promise<Record<string, never>> {
    const { email } = forgotBody.parse(body);
    await this.links.forgotPassword(email, clientIp(request.ip), requestId(request));
    return {};
  }

  @Post('password/reset')
  @HttpCode(204)
  async reset(@Body() body: unknown, @Req() request: Request): Promise<void> {
    const { token: value, newPassword } = resetBody.parse(body);
    await this.links.resetPassword(value, newPassword, clientIp(request.ip), requestId(request));
  }

  @Post('invitations/inspect')
  @HttpCode(200)
  inspect(@Body() body: unknown, @Req() request: Request) {
    const { token: value } = inspectBody.parse(body);
    return this.links.inspectInvitation(value, clientIp(request.ip), sessionTokenFrom(request));
  }

  @Post('invitations/accept')
  @HttpCode(200)
  async accept(@Body() body: unknown, @Req() request: Request) {
    const input = acceptBody.parse(body);
    const next = await this.links.acceptInvitation(
      input,
      clientIp(request.ip),
      sessionTokenFrom(request),
      requestId(request),
    );
    return { next };
  }
}

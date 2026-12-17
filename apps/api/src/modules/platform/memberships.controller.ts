import { Controller, HttpCode, Inject, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { Core } from '../../common/access/modules.js';
import { RequirePermission } from '../../common/access/require-permission.js';
import type { RequestAuth } from '../../common/auth/auth.service.js';
import type { RequestWithId } from '../../common/errors/request-id.js';
import { InvitationsService } from './invitations.service.js';

// Membership endpoints (architecture 5). M1-8 adds sending an invitation; the rest of the
// membership screens come with M1-11. The tenant comes from the session only.

@Controller('memberships')
@Core()
export class MembershipsController {
  constructor(@Inject(InvitationsService) private readonly invitations: InvitationsService) {}

  /** Creates or re-sends the invitation. Always 202 {}: the answer never shows whether the email has an account. */
  @Post(':id/invite')
  @HttpCode(202)
  @RequirePermission('memberships.invite')
  async invite(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Req() request: { auth?: RequestAuth } & RequestWithId,
  ): Promise<Record<string, never>> {
    if (!request.auth) throw new Error('SessionGuard did not run');
    await this.invitations.send(request.auth, id, request.requestId ?? 'unknown');
    return {};
  }
}

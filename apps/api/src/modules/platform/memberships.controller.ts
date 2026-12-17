import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
} from '@nestjs/common';
import { Core } from '../../common/access/modules.js';
import { RequirePermission } from '../../common/access/require-permission.js';
import type { RequestAuth } from '../../common/auth/auth.service.js';
import type { RequestWithId } from '../../common/errors/request-id.js';
import { InvitationsService } from './invitations.service.js';
import {
  newPersonSchema,
  peopleQuerySchema,
  personPatchSchema,
  reasonSchema,
  rolesSchema,
} from './people-schemas.js';
import { PeopleService } from './people.service.js';

// Membership endpoints (architecture 5, M1-8, M1-11). The tenant, and for a distributor user
// the distributor, come from the session only; a person outside the caller's scope is 404.

type Request = { auth?: RequestAuth } & RequestWithId;

function authOf(request: Request): RequestAuth {
  if (!request.auth) throw new Error('SessionGuard did not run');
  return request.auth;
}
const requestId = (request: Request) => request.requestId ?? 'unknown';
const uuid = new ParseUUIDPipe();

@Controller('memberships')
@Core()
export class MembershipsController {
  constructor(
    @Inject(InvitationsService) private readonly invitations: InvitationsService,
    @Inject(PeopleService) private readonly people: PeopleService,
  ) {}

  @Get()
  @RequirePermission('memberships.view')
  list(@Query() query: unknown, @Req() request: Request) {
    return this.people.list(authOf(request), peopleQuerySchema.parse(query));
  }

  /** Adds a person and sends the invitation, in one step (M1-11 rule 1). */
  @Post()
  @HttpCode(201)
  @RequirePermission('memberships.invite')
  create(@Body() body: unknown, @Req() request: Request) {
    return this.people.create(authOf(request), newPersonSchema.parse(body), requestId(request));
  }

  @Get(':id')
  @RequirePermission('memberships.view')
  get(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.people.get(authOf(request), id);
  }

  @Patch(':id')
  @RequirePermission('memberships.edit')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.people.update(
      authOf(request),
      id,
      personPatchSchema.parse(body),
      requestId(request),
    );
  }

  @Put(':id/roles')
  @RequirePermission('memberships.edit')
  setRoles(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.people.setRoles(
      authOf(request),
      id,
      rolesSchema.parse(body).roles,
      requestId(request),
    );
  }

  /** "Remove" is suspend: nothing is deleted. */
  @Post(':id/suspend')
  @HttpCode(200)
  @RequirePermission('memberships.suspend')
  suspend(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.people.suspend(
      authOf(request),
      id,
      reasonSchema.parse(body).reason,
      requestId(request),
    );
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  @RequirePermission('memberships.reactivate')
  reactivate(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.people.reactivate(
      authOf(request),
      id,
      reasonSchema.parse(body).reason,
      requestId(request),
    );
  }

  /** Creates or re-sends the invitation. Always 202 {}: the answer never shows whether the email has an account. */
  @Post(':id/invite')
  @HttpCode(202)
  @RequirePermission('memberships.invite')
  async invite(
    @Param('id', uuid) id: string,
    @Req() request: Request,
  ): Promise<Record<string, never>> {
    await this.invitations.send(authOf(request), id, requestId(request));
    return {};
  }

  @Post(':id/cancel-invitation')
  @HttpCode(200)
  @RequirePermission('memberships.invite')
  async cancelInvitation(@Param('id', uuid) id: string, @Req() request: Request) {
    await this.invitations.cancel(authOf(request), id, requestId(request));
    return this.people.get(authOf(request), id);
  }
}

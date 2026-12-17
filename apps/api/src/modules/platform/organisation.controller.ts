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
  Req,
} from '@nestjs/common';
import { Core } from '../../common/access/modules.js';
import { RequirePermission } from '../../common/access/require-permission.js';
import type { RequestAuth } from '../../common/auth/auth.service.js';
import type { RequestWithId } from '../../common/errors/request-id.js';
import { OrganisationService } from './organisation.service.js';
import {
  distributorPatchSchema,
  newDistributorSchema,
  newOrgUnitSchema,
  newTeamSchema,
  orgUnitPatchSchema,
  teamMembersSchema,
  teamPatchSchema,
} from './people-schemas.js';

// Distributors, teams and org units (architecture 5, M1-11 rule 7): viewing needs the view
// permission, creating and editing the manage permission, which only the tenant admin holds.
// Distributor users have neither (architecture 4.3).

type Request = { auth?: RequestAuth } & RequestWithId;

function authOf(request: Request): RequestAuth {
  if (!request.auth) throw new Error('SessionGuard did not run');
  return request.auth;
}
const requestId = (request: Request) => request.requestId ?? 'unknown';
const uuid = new ParseUUIDPipe();

@Controller('distributors')
@Core()
export class DistributorsController {
  constructor(@Inject(OrganisationService) private readonly org: OrganisationService) {}

  @Get()
  @RequirePermission('distributors.view')
  list(@Req() request: Request) {
    return this.org.listDistributors(authOf(request));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('distributors.manage')
  create(@Body() body: unknown, @Req() request: Request) {
    return this.org.createDistributor(
      authOf(request),
      newDistributorSchema.parse(body),
      requestId(request),
    );
  }

  /** Name and contact; status `inactive` stops its users' access to this tenant (with a reason). */
  @Patch(':id')
  @RequirePermission('distributors.manage')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.org.updateDistributor(
      authOf(request),
      id,
      distributorPatchSchema.parse(body),
      requestId(request),
    );
  }
}

@Controller('teams')
@Core()
export class TeamsController {
  constructor(@Inject(OrganisationService) private readonly org: OrganisationService) {}

  @Get()
  @RequirePermission('teams.view')
  list(@Req() request: Request) {
    return this.org.listTeams(authOf(request));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('teams.manage')
  create(@Body() body: unknown, @Req() request: Request) {
    return this.org.createTeam(authOf(request), newTeamSchema.parse(body), requestId(request));
  }

  @Patch(':id')
  @RequirePermission('teams.manage')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.org.updateTeam(
      authOf(request),
      id,
      teamPatchSchema.parse(body),
      requestId(request),
    );
  }

  @Put(':id/members')
  @RequirePermission('teams.manage')
  setMembers(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.org.setTeamMembers(
      authOf(request),
      id,
      teamMembersSchema.parse(body),
      requestId(request),
    );
  }
}

@Controller('org-units')
@Core()
export class OrgUnitsController {
  constructor(@Inject(OrganisationService) private readonly org: OrganisationService) {}

  @Get()
  @RequirePermission('org_units.view')
  list(@Req() request: Request) {
    return this.org.listOrgUnits(authOf(request));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('org_units.manage')
  create(@Body() body: unknown, @Req() request: Request) {
    return this.org.createOrgUnit(
      authOf(request),
      newOrgUnitSchema.parse(body),
      requestId(request),
    );
  }

  @Patch(':id')
  @RequirePermission('org_units.manage')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.org.updateOrgUnit(
      authOf(request),
      id,
      orgUnitPatchSchema.parse(body),
      requestId(request),
    );
  }
}

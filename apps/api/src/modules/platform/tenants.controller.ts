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
  Query,
  Put,
  Req,
} from '@nestjs/common';
import { Core } from '../../common/access/modules.js';
import {
  RequirePermission,
  RequirePlatformPermission,
  type RequestAccess,
} from '../../common/access/require-permission.js';
import { AppError } from '../../common/errors/app-error.js';
import type { RequestWithId } from '../../common/errors/request-id.js';
import {
  createTenantSchema,
  firstAdminSchema,
  moduleChangeSchema,
  profilePatchSchema,
  settingsPatchSchema,
  statusChangeSchema,
  tenantsQuerySchema,
} from '@machinecare/shared';
import { TenantAdminService } from './tenant-admin.service.js';
import { TenantsService } from './tenants.service.js';

// Tenant endpoints (M1-10, architecture 5). /platform/* is for TES admin sessions only
// (@RequirePlatformPermission); /tenant/* is for tenant sessions only (@RequirePermission), so
// each kind of session is refused on the other's endpoints (D-068 3). The TES admin's user ID
// and the tenant come from the session, never from the request.

type Request = { access?: RequestAccess; auth?: { userId: string } } & RequestWithId;

const requestId = (request: Request) => request.requestId ?? 'unknown';

function platformAdmin(request: Request): string {
  if (request.access?.kind !== 'platform')
    throw new AppError('PERMISSION_DENIED', 'Permission denied');
  return request.access.userId;
}

function tenantActor(request: Request) {
  if (request.access?.kind !== 'tenant' || !request.auth) {
    throw new AppError('PERMISSION_DENIED', 'Permission denied');
  }
  return {
    tenantId: request.access.tenantId,
    userId: request.auth.userId,
    requestId: requestId(request),
  };
}

@Controller('platform/tenants')
@Core()
export class PlatformTenantsController {
  constructor(@Inject(TenantsService) private readonly tenants: TenantsService) {}

  @Get()
  @RequirePlatformPermission('platform.tenants.view')
  list(@Query() query: unknown, @Req() request: Request) {
    return this.tenants.list(platformAdmin(request), tenantsQuerySchema.parse(query));
  }

  @Post()
  @HttpCode(201)
  @RequirePlatformPermission('platform.tenants.create')
  create(@Body() body: unknown, @Req() request: Request) {
    return this.tenants.create(
      platformAdmin(request),
      createTenantSchema.parse(body),
      requestId(request),
    );
  }

  @Get(':id')
  @RequirePlatformPermission('platform.tenants.view')
  get(@Param('id', new ParseUUIDPipe()) id: string, @Req() request: Request) {
    return this.tenants.get(platformAdmin(request), id);
  }

  /** Suspend or activate, with a reason. */
  @Patch(':id')
  @RequirePlatformPermission('platform.tenants.suspend')
  setStatus(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    return this.tenants.setStatus(
      platformAdmin(request),
      id,
      statusChangeSchema.parse(body),
      requestId(request),
    );
  }

  /** Re-send the first admin's invitation, or correct their name, email or phone. */
  @Post(':id/first-admin')
  @HttpCode(202)
  @RequirePlatformPermission('platform.tenants.edit')
  async inviteFirstAdmin(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
    @Req() request: Request,
  ): Promise<Record<string, never>> {
    await this.tenants.inviteFirstAdmin(platformAdmin(request), id, firstAdminSchema.parse(body));
    return {};
  }

  @Put(':id/modules/:code')
  @RequirePlatformPermission('platform.modules.manage')
  async setModule(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Param('code') code: string,
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const { state } = moduleChangeSchema.parse(body);
    return {
      modules: await this.tenants.setModule(
        platformAdmin(request),
        id,
        code,
        state,
        requestId(request),
      ),
    };
  }
}

@Controller('platform/settings')
@Core()
export class PlatformSettingsController {
  constructor(@Inject(TenantsService) private readonly tenants: TenantsService) {}

  @Get()
  @RequirePlatformPermission('platform.settings.view')
  get(@Req() request: Request) {
    return this.tenants.getPlatformSettings(platformAdmin(request));
  }

  @Patch()
  @RequirePlatformPermission('platform.settings.edit')
  update(@Body() body: unknown, @Req() request: Request) {
    const { settings, version } = settingsPatchSchema.parse(body);
    return this.tenants.updatePlatformSettings(
      platformAdmin(request),
      settings,
      version,
      requestId(request),
    );
  }
}

@Controller('tenant')
@Core()
export class TenantController {
  constructor(@Inject(TenantAdminService) private readonly tenant: TenantAdminService) {}

  @Get()
  @RequirePermission('tenant.profile.view')
  profile(@Req() request: Request) {
    return this.tenant.getProfile(tenantActor(request).tenantId);
  }

  /** Company profile only; status and modules are refused as unknown fields. */
  @Patch()
  @RequirePermission('tenant.profile.edit')
  updateProfile(@Body() body: unknown, @Req() request: Request) {
    return this.tenant.updateProfile(tenantActor(request), profilePatchSchema.parse(body));
  }

  @Get('settings')
  @RequirePermission('tenant.settings.view')
  settings(@Req() request: Request) {
    return this.tenant.getSettings(tenantActor(request).tenantId);
  }

  @Patch('settings')
  @RequirePermission('tenant.settings.edit')
  updateSettings(@Body() body: unknown, @Req() request: Request) {
    const { settings, version } = settingsPatchSchema.parse(body);
    return this.tenant.updateSettings(tenantActor(request), settings, version);
  }

  @Get('modules')
  @RequirePermission('tenant.modules.view')
  async modules(@Req() request: Request) {
    return { modules: await this.tenant.modules(tenantActor(request).tenantId) };
  }
}

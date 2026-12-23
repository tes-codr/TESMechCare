import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { Core } from '../../common/access/modules.js';
import {
  RequirePermission,
  RequirePlatformPermission,
  type RequestAccess,
} from '../../common/access/require-permission.js';
import type { RequestAuth } from '../../common/auth/auth.service.js';
import { AppError } from '../../common/errors/app-error.js';
import { auditQuerySchema, tenantAuditReadSchema } from '@machinecare/shared';
import { AuditListService } from './audit-list.service.js';

// Audit list endpoints (M1-12, architecture 5). Read only: there is no endpoint that edits,
// deletes or exports audit entries. The tenant list needs a tenant session with audit.view;
// the platform list and a tenant read need a TES admin session (D-068 3).

type Request = { auth?: RequestAuth; access?: RequestAccess };

function authOf(request: Request): RequestAuth {
  if (!request.auth) throw new Error('SessionGuard did not run');
  return request.auth;
}

function platformAdmin(request: Request): string {
  if (request.access?.kind !== 'platform')
    throw new AppError('PERMISSION_DENIED', 'Permission denied');
  return request.access.userId;
}

@Controller('audit')
@Core()
export class AuditController {
  constructor(@Inject(AuditListService) private readonly audit: AuditListService) {}

  @Get()
  @RequirePermission('audit.view')
  list(@Query() query: unknown, @Req() request: Request) {
    return this.audit.tenantList(authOf(request), auditQuerySchema.parse(query));
  }
}

@Controller('platform')
@Core()
export class PlatformAuditController {
  constructor(@Inject(AuditListService) private readonly audit: AuditListService) {}

  @Get('audit')
  @RequirePlatformPermission('platform.audit.view')
  list(@Query() query: unknown, @Req() request: Request) {
    return this.audit.platformList(platformAdmin(request), auditQuerySchema.parse(query));
  }

  /** POST: the reason travels in the body, and the read itself is written to the audit. */
  @Post('tenants/:id/audit')
  @HttpCode(200)
  @RequirePlatformPermission('platform.tenant_audit.read')
  readTenant(
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    const { reason, ...query } = tenantAuditReadSchema.parse(body);
    return this.audit.tenantListForPlatform(platformAdmin(request), id, reason, query);
  }
}

import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { qrIssueSchema, qrLabelsSchema, qrRemoveSchema } from '@machinecare/shared';
import { RequireModule } from '../../common/access/modules.js';
import { RequirePermission } from '../../common/access/require-permission.js';
import { Public } from '../../common/auth/session.guard.js';
import { clientIp } from '../../common/auth/auth.controller.js';
import type { RequestAuth } from '../../common/auth/auth.service.js';
import type { RequestWithId } from '../../common/errors/request-id.js';
import { QrService } from './qr.service.js';

// QR endpoints (architecture 5, M2-9). Labels: REGISTRY module, machines.manage to issue,
// replace or remove, machines.view to see whether a machine has one and to scan signed in. The
// public card needs no session; it is never cached or indexed.

type Request = { auth?: RequestAuth; ip?: string } & RequestWithId;

function authOf(request: Request): RequestAuth {
  if (!request.auth) throw new Error('SessionGuard did not run');
  return request.auth;
}
const requestId = (request: Request) => request.requestId ?? 'unknown';
const ipOf = (request: Request) => clientIp(request.ip) ?? 'unknown';
const uuid = new ParseUUIDPipe();

@Controller('machines')
@RequireModule('REGISTRY')
export class MachineQrController {
  constructor(@Inject(QrService) private readonly qr: QrService) {}

  /** Signed-in scan: the machine, if it is yours to see. */
  @Get('by-qr/:token')
  @RequirePermission('machines.view')
  scan(@Param('token') token: string, @Req() request: Request) {
    return this.qr.resolve(authOf(request), token, ipOf(request));
  }

  /** An A4 sheet: labels for the chosen machines that have none. */
  @Post('qr/labels')
  @HttpCode(201)
  @RequirePermission('machines.manage')
  sheet(@Body() body: unknown, @Req() request: Request) {
    return this.qr.issueMany(
      authOf(request),
      qrLabelsSchema.parse(body).machineIds,
      requestId(request),
    );
  }

  @Get(':id/qr')
  @RequirePermission('machines.view')
  status(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.qr.status(authOf(request), id);
  }

  /** Issues the label, or replaces it (reason required); the response is the printable label. */
  @Post(':id/qr')
  @HttpCode(201)
  @RequirePermission('machines.manage')
  issue(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.qr.issue(authOf(request), id, qrIssueSchema.parse(body), requestId(request));
  }

  @Post(':id/qr/remove')
  @HttpCode(200)
  @RequirePermission('machines.manage')
  remove(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.qr.remove(
      authOf(request),
      id,
      qrRemoveSchema.parse(body).reason,
      requestId(request),
    );
  }
}

@Controller('public/qr')
@Public()
export class PublicQrController {
  constructor(@Inject(QrService) private readonly qr: QrService) {}

  @Get(':token')
  @Header('Cache-Control', 'no-store')
  @Header('X-Robots-Tag', 'noindex, nofollow')
  card(@Param('token') token: string, @Req() request: Request) {
    return this.qr.publicCard(token, ipOf(request));
  }
}

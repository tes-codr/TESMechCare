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
import {
  approvalSchema,
  attachmentPatchSchema,
  configurationPutSchema,
  machineComponentPatchSchema,
  machinePatchSchema,
  machinesQuerySchema,
  newAttachmentSchema,
  newMachineComponentSchema,
  newMachineSchema,
  rejectionSchema,
} from '@machinecare/shared';
import { RequireModule } from '../../common/access/modules.js';
import { RequirePermission } from '../../common/access/require-permission.js';
import type { RequestAuth } from '../../common/auth/auth.service.js';
import type { RequestWithId } from '../../common/errors/request-id.js';
import { MachinesService } from './machines.service.js';

// Machine endpoints (architecture 5, M2-6). Every endpoint needs the REGISTRY module; reading
// needs machines.view, changing machines.manage, approving machines.approve. The tenant and, for
// distributor users, the distributor come from the session; a machine outside the caller's
// machine scope is 404 (AC-016).

type Request = { auth?: RequestAuth } & RequestWithId;

function authOf(request: Request): RequestAuth {
  if (!request.auth) throw new Error('SessionGuard did not run');
  return request.auth;
}
const requestId = (request: Request) => request.requestId ?? 'unknown';
const uuid = new ParseUUIDPipe();

@Controller('machines')
@RequireModule('REGISTRY')
export class MachinesController {
  constructor(@Inject(MachinesService) private readonly machines: MachinesService) {}

  @Get()
  @RequirePermission('machines.view')
  list(@Query() query: unknown, @Req() request: Request) {
    return this.machines.list(authOf(request), machinesQuerySchema.parse(query));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('machines.manage')
  register(@Body() body: unknown, @Req() request: Request) {
    return this.machines.register(
      authOf(request),
      newMachineSchema.parse(body),
      requestId(request),
    );
  }

  @Get(':id')
  @RequirePermission('machines.view')
  get(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.machines.get(authOf(request), id);
  }

  @Patch(':id')
  @RequirePermission('machines.manage')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.machines.update(
      authOf(request),
      id,
      machinePatchSchema.parse(body),
      requestId(request),
    );
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission('machines.approve')
  approve(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    const { version } = approvalSchema.parse(body);
    return this.machines.decide(
      authOf(request),
      id,
      { version, approve: true },
      requestId(request),
    );
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission('machines.approve')
  reject(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    const { version, reason } = rejectionSchema.parse(body);
    return this.machines.decide(
      authOf(request),
      id,
      { version, approve: false, reason },
      requestId(request),
    );
  }

  /** A corrected rejected machine goes back to waiting for approval. */
  @Post(':id/resubmit')
  @HttpCode(200)
  @RequirePermission('machines.manage')
  resubmit(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    const { version } = approvalSchema.parse(body);
    return this.machines.resubmit(authOf(request), id, version, requestId(request));
  }

  @Get(':id/configuration')
  @RequirePermission('machines.view')
  configuration(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.machines.getConfiguration(authOf(request), id);
  }

  @Put(':id/configuration')
  @RequirePermission('machines.manage')
  putConfiguration(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.machines.putConfiguration(
      authOf(request),
      id,
      configurationPutSchema.parse(body),
      requestId(request),
    );
  }

  @Post(':id/components')
  @HttpCode(201)
  @RequirePermission('machines.manage')
  addComponent(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.machines.addComponent(
      authOf(request),
      id,
      newMachineComponentSchema.parse(body),
      requestId(request),
    );
  }

  @Get(':id/attachments')
  @RequirePermission('machines.view')
  documents(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.machines.listDocuments(authOf(request), id);
  }

  @Post(':id/attachments')
  @HttpCode(201)
  @RequirePermission('machines.manage')
  addDocument(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.machines.addDocument(
      authOf(request),
      id,
      newAttachmentSchema.parse(body),
      requestId(request),
    );
  }

  @Patch(':id/attachments/:attachmentId')
  @RequirePermission('machines.manage')
  updateDocument(
    @Param('id', uuid) id: string,
    @Param('attachmentId', uuid) attachmentId: string,
    @Body() body: unknown,
    @Req() request: Request,
  ) {
    return this.machines.updateDocument(
      authOf(request),
      id,
      attachmentId,
      attachmentPatchSchema.parse(body),
      requestId(request),
    );
  }
}

@Controller('machine-components')
@RequireModule('REGISTRY')
export class MachineComponentsController {
  constructor(@Inject(MachinesService) private readonly machines: MachinesService) {}

  @Patch(':id')
  @RequirePermission('machines.manage')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.machines.updateComponent(
      authOf(request),
      id,
      machineComponentPatchSchema.parse(body),
      requestId(request),
    );
  }
}

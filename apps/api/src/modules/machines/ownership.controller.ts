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
import {
  cancelChangeSchema,
  distributorChangeSchema,
  operatorChangeSchema,
  ownershipChangesQuerySchema,
  payingCustomerSchema,
  replaceSchema,
  retireSchema,
  transferSchema,
} from '@machinecare/shared';
import { RequireModule } from '../../common/access/modules.js';
import { RequirePermission } from '../../common/access/require-permission.js';
import type { RequestAuth } from '../../common/auth/auth.service.js';
import type { RequestWithId } from '../../common/errors/request-id.js';
import { OwnershipService } from './ownership.service.js';

// Ownership endpoints (architecture 5, M2-7). REGISTRY module; every change needs
// machines.transfer (tenant admin, service manager), reading the history machines.view. The
// machine scope applies (404 outside).

type Request = { auth?: RequestAuth } & RequestWithId;

function authOf(request: Request): RequestAuth {
  if (!request.auth) throw new Error('SessionGuard did not run');
  return request.auth;
}
const requestId = (request: Request) => request.requestId ?? 'unknown';
const uuid = new ParseUUIDPipe();

@Controller('machines')
@RequireModule('REGISTRY')
export class MachineOwnershipController {
  constructor(@Inject(OwnershipService) private readonly ownership: OwnershipService) {}

  @Get(':id/ownership')
  @RequirePermission('machines.view')
  history(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.ownership.history(authOf(request), id);
  }

  @Post(':id/transfer')
  @HttpCode(200)
  @RequirePermission('machines.transfer')
  transfer(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.ownership.transfer(
      authOf(request),
      id,
      transferSchema.parse(body),
      requestId(request),
    );
  }

  @Post(':id/operator')
  @HttpCode(200)
  @RequirePermission('machines.transfer')
  operator(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.ownership.operator(
      authOf(request),
      id,
      operatorChangeSchema.parse(body),
      requestId(request),
    );
  }

  @Post(':id/paying-customer')
  @HttpCode(200)
  @RequirePermission('machines.transfer')
  payingCustomer(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.ownership.payingCustomer(
      authOf(request),
      id,
      payingCustomerSchema.parse(body),
      requestId(request),
    );
  }

  @Post(':id/distributor')
  @HttpCode(200)
  @RequirePermission('machines.transfer')
  distributor(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.ownership.distributor(
      authOf(request),
      id,
      distributorChangeSchema.parse(body),
      requestId(request),
    );
  }

  @Post(':id/replace')
  @HttpCode(201)
  @RequirePermission('machines.transfer')
  replace(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.ownership.replace(
      authOf(request),
      id,
      replaceSchema.parse(body),
      requestId(request),
    );
  }

  @Post(':id/retire')
  @HttpCode(200)
  @RequirePermission('machines.transfer')
  retire(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.ownership.retire(authOf(request), id, retireSchema.parse(body), requestId(request));
  }
}

@Controller('ownership-changes')
@RequireModule('REGISTRY')
export class OwnershipChangesController {
  constructor(@Inject(OwnershipService) private readonly ownership: OwnershipService) {}

  /** Waiting changes, or those the job cancelled because the machine had changed. */
  @Get()
  @RequirePermission('machines.transfer')
  list(@Query() query: unknown, @Req() request: Request) {
    return this.ownership.list(authOf(request), ownershipChangesQuerySchema.parse(query));
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @RequirePermission('machines.transfer')
  cancel(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.ownership.cancel(
      authOf(request),
      id,
      cancelChangeSchema.parse(body),
      requestId(request),
    );
  }
}

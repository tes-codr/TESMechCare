import {
  Body,
  Controller,
  Delete,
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
  contactPatchSchema,
  customerPatchSchema,
  customerPersonPatchSchema,
  customerPersonSchema,
  customersQuerySchema,
  externalIdSchema,
  gstin,
  newContactSchema,
  newCustomerSchema,
  newRelationshipSchema,
  newSiteSchema,
  sitePatchSchema,
} from '@machinecare/shared';
import { z } from 'zod';
import { RequireModule } from '../../common/access/modules.js';
import { RequirePermission } from '../../common/access/require-permission.js';
import type { RequestAuth } from '../../common/auth/auth.service.js';
import type { RequestWithId } from '../../common/errors/request-id.js';
import { CustomerPeopleService } from './customer-people.service.js';
import { CustomersService } from './customers.service.js';

// Customer endpoints (architecture 5, M2-4). Every endpoint needs the CUSTOMER module; reading
// needs customers.view, changing customers.manage. The tenant and, for distributor users, the
// distributor come from the session; a customer outside the caller's scope is 404 (AC-016).

type Request = { auth?: RequestAuth } & RequestWithId;

function authOf(request: Request): RequestAuth {
  if (!request.auth) throw new Error('SessionGuard did not run');
  return request.auth;
}
const requestId = (request: Request) => request.requestId ?? 'unknown';
const uuid = new ParseUUIDPipe();
const gstinQuery = z.object({ gstin, exceptId: z.uuid().optional() }).strict();

@Controller('customers')
@RequireModule('CUSTOMER')
export class CustomersController {
  constructor(@Inject(CustomersService) private readonly customers: CustomersService) {}

  @Get()
  @RequirePermission('customers.view')
  list(@Query() query: unknown, @Req() request: Request) {
    return this.customers.list(authOf(request), customersQuerySchema.parse(query));
  }

  /** D-077: how many customers already use a GSTIN, so the form can warn (never a block). */
  @Get('gstin-check')
  @RequirePermission('customers.view')
  gstinCheck(@Query() query: unknown, @Req() request: Request) {
    const { gstin: value, exceptId } = gstinQuery.parse(query);
    return this.customers.gstinUsers(authOf(request), value, exceptId);
  }

  /** A customer with its sites and contacts, in one step. */
  @Post()
  @HttpCode(201)
  @RequirePermission('customers.manage')
  create(@Body() body: unknown, @Req() request: Request) {
    return this.customers.create(
      authOf(request),
      newCustomerSchema.parse(body),
      requestId(request),
    );
  }

  @Get(':id')
  @RequirePermission('customers.view')
  get(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.customers.get(authOf(request), id);
  }

  @Patch(':id')
  @RequirePermission('customers.manage')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.customers.update(
      authOf(request),
      id,
      customerPatchSchema.parse(body),
      requestId(request),
    );
  }

  @Post(':id/sites')
  @HttpCode(201)
  @RequirePermission('customers.manage')
  addSite(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.customers.addSite(
      authOf(request),
      id,
      newSiteSchema.parse(body),
      requestId(request),
    );
  }

  @Post(':id/contacts')
  @HttpCode(201)
  @RequirePermission('customers.manage')
  addContact(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.customers.addContact(
      authOf(request),
      id,
      newContactSchema.parse(body),
      requestId(request),
    );
  }

  @Post(':id/relationships')
  @HttpCode(201)
  @RequirePermission('customers.manage')
  addRelationship(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.customers.addRelationship(
      authOf(request),
      id,
      newRelationshipSchema.parse(body),
      requestId(request),
    );
  }

  /** The customer's ID in an external system (FR-CUS-005); the system name is typed (D-077). */
  @Put(':id/external-ids')
  @RequirePermission('customers.manage')
  setExternalId(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.customers.setExternalId(
      authOf(request),
      id,
      externalIdSchema.parse(body),
      requestId(request),
    );
  }
}

@Controller('sites')
@RequireModule('CUSTOMER')
export class SitesController {
  constructor(@Inject(CustomersService) private readonly customers: CustomersService) {}

  @Patch(':id')
  @RequirePermission('customers.manage')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.customers.updateSite(
      authOf(request),
      id,
      sitePatchSchema.parse(body),
      requestId(request),
    );
  }
}

@Controller('contacts')
@RequireModule('CUSTOMER')
export class ContactsController {
  constructor(@Inject(CustomersService) private readonly customers: CustomersService) {}

  @Patch(':id')
  @RequirePermission('customers.manage')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.customers.updateContact(
      authOf(request),
      id,
      contactPatchSchema.parse(body),
      requestId(request),
    );
  }
}

@Controller('relationships')
@RequireModule('CUSTOMER')
export class RelationshipsController {
  constructor(@Inject(CustomersService) private readonly customers: CustomersService) {}

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('customers.manage')
  async remove(@Param('id', uuid) id: string, @Req() request: Request): Promise<void> {
    await this.customers.removeRelationship(authOf(request), id, requestId(request));
  }
}

// A customer's people (M2-11): registered with roles and site limits; customer.manage holders
// see them, the tenant admin gives the roles (roles.assign_customer); invited with the portal.
@Controller('customers')
@RequireModule('CUSTOMER')
export class CustomerPeopleController {
  constructor(@Inject(CustomerPeopleService) private readonly people: CustomerPeopleService) {}

  @Get(':id/people')
  @RequirePermission('customers.view')
  list(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.people.list(authOf(request), id);
  }

  @Post(':id/people')
  @HttpCode(201)
  @RequirePermission('roles.assign_customer')
  register(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.people.register(
      authOf(request),
      id,
      customerPersonSchema.parse(body),
      requestId(request),
    );
  }
}

@Controller('customer-people')
@RequireModule('CUSTOMER')
export class CustomerPersonController {
  constructor(@Inject(CustomerPeopleService) private readonly people: CustomerPeopleService) {}

  @Patch(':id')
  @RequirePermission('roles.assign_customer')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.people.update(
      authOf(request),
      id,
      customerPersonPatchSchema.parse(body),
      requestId(request),
    );
  }

  /** Refused until the customer portal (M5). */
  @Post(':id/invite')
  @HttpCode(202)
  @RequirePermission('roles.assign_customer')
  invite(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.people.invite(authOf(request), id);
  }
}

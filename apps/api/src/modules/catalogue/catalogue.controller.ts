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
  Req,
} from '@nestjs/common';
import {
  componentPatchSchema,
  manufacturerPatchSchema,
  modelPatchSchema,
  modelsQuerySchema,
  newComponentSchema,
  newManufacturerSchema,
  newModelSchema,
  newReadingParameterSchema,
  readingParameterPatchSchema,
} from '@machinecare/shared';
import { RequireModule } from '../../common/access/modules.js';
import { RequirePermission } from '../../common/access/require-permission.js';
import type { RequestAuth } from '../../common/auth/auth.service.js';
import type { RequestWithId } from '../../common/errors/request-id.js';
import { CatalogueService } from './catalogue.service.js';

// Catalogue endpoints (architecture 5, M2-3). Part of Machine Registry: every endpoint needs the
// REGISTRY module. Reading needs catalogue.view (staff and distributor users), changing
// catalogue.manage (tenant admin). The tenant comes from the session only.

type Request = { auth?: RequestAuth } & RequestWithId;

function authOf(request: Request): RequestAuth {
  if (!request.auth) throw new Error('SessionGuard did not run');
  return request.auth;
}
const requestId = (request: Request) => request.requestId ?? 'unknown';
const uuid = new ParseUUIDPipe();

@Controller('manufacturers')
@RequireModule('REGISTRY')
export class ManufacturersController {
  constructor(@Inject(CatalogueService) private readonly catalogue: CatalogueService) {}

  @Get()
  @RequirePermission('catalogue.view')
  list(@Req() request: Request) {
    return this.catalogue.listManufacturers(authOf(request));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('catalogue.manage')
  create(@Body() body: unknown, @Req() request: Request) {
    return this.catalogue.createManufacturer(
      authOf(request),
      newManufacturerSchema.parse(body),
      requestId(request),
    );
  }

  @Patch(':id')
  @RequirePermission('catalogue.manage')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.catalogue.updateManufacturer(
      authOf(request),
      id,
      manufacturerPatchSchema.parse(body),
      requestId(request),
    );
  }
}

@Controller('models')
@RequireModule('REGISTRY')
export class ModelsController {
  constructor(@Inject(CatalogueService) private readonly catalogue: CatalogueService) {}

  @Get()
  @RequirePermission('catalogue.view')
  list(@Query() query: unknown, @Req() request: Request) {
    const { manufacturerId, includeInactive } = modelsQuerySchema.parse(query);
    return this.catalogue.listModels(authOf(request), manufacturerId, includeInactive === 'true');
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('catalogue.manage')
  create(@Body() body: unknown, @Req() request: Request) {
    return this.catalogue.createModel(
      authOf(request),
      newModelSchema.parse(body),
      requestId(request),
    );
  }

  @Get(':id')
  @RequirePermission('catalogue.view')
  get(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.catalogue.getModel(authOf(request), id);
  }

  @Patch(':id')
  @RequirePermission('catalogue.manage')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.catalogue.updateModel(
      authOf(request),
      id,
      modelPatchSchema.parse(body),
      requestId(request),
    );
  }

  @Post(':id/components')
  @HttpCode(201)
  @RequirePermission('catalogue.manage')
  addComponent(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.catalogue.createComponent(
      authOf(request),
      id,
      newComponentSchema.parse(body),
      requestId(request),
    );
  }
}

@Controller('components')
@RequireModule('REGISTRY')
export class ComponentsController {
  constructor(@Inject(CatalogueService) private readonly catalogue: CatalogueService) {}

  @Patch(':id')
  @RequirePermission('catalogue.manage')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.catalogue.updateComponent(
      authOf(request),
      id,
      componentPatchSchema.parse(body),
      requestId(request),
    );
  }
}

@Controller('reading-parameters')
@RequireModule('REGISTRY')
export class ReadingParametersController {
  constructor(@Inject(CatalogueService) private readonly catalogue: CatalogueService) {}

  @Get()
  @RequirePermission('catalogue.view')
  list(@Req() request: Request) {
    return this.catalogue.listReadingParameters(authOf(request));
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('catalogue.manage')
  create(@Body() body: unknown, @Req() request: Request) {
    return this.catalogue.createReadingParameter(
      authOf(request),
      newReadingParameterSchema.parse(body),
      requestId(request),
    );
  }

  @Patch(':id')
  @RequirePermission('catalogue.manage')
  update(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.catalogue.updateReadingParameter(
      authOf(request),
      id,
      readingParameterPatchSchema.parse(body),
      requestId(request),
    );
  }
}

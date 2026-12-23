import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
} from '@nestjs/common';
import { newUploadSchema } from '@machinecare/shared';
import { Core } from '../access/modules.js';
import { RequirePermission } from '../access/require-permission.js';
import type { RequestAuth } from '../auth/auth.service.js';
import { FilesService } from './files.service.js';

// File endpoints (architecture 5, 7; M2-5). Files serve every module, so they are core; who may
// open a file is decided by the record it is attached to (FilesService.link, 404 outside scope).

type Request = { auth?: RequestAuth };

function authOf(request: Request): RequestAuth {
  if (!request.auth) throw new Error('SessionGuard did not run');
  return request.auth;
}
const uuid = new ParseUUIDPipe();

@Controller('files')
@Core()
export class FilesController {
  constructor(@Inject(FilesService) private readonly files: FilesService) {}

  /** Step 1: a pending file and a signed upload link for the file host. */
  @Post()
  @HttpCode(201)
  @RequirePermission('files.upload')
  create(@Body() body: unknown, @Req() request: Request) {
    return this.files.createUpload(authOf(request), newUploadSchema.parse(body));
  }

  /** Step 3: the API checks what arrived and marks it stored. */
  @Post(':id/complete')
  @HttpCode(200)
  @RequirePermission('files.upload')
  complete(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.files.complete(authOf(request), id);
  }

  /** A signed download link, after the scope check of the record the file belongs to. */
  @Get(':id')
  download(@Param('id', uuid) id: string, @Req() request: Request) {
    return this.files.link(authOf(request), id);
  }
}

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
  newReadingSchema,
  readingReviewSchema,
  readingsQuerySchema,
  readingsToReviewQuerySchema,
  timelineQuerySchema,
} from '@machinecare/shared';
import { RequireModule } from '../../common/access/modules.js';
import { RequirePermission } from '../../common/access/require-permission.js';
import type { RequestAuth } from '../../common/auth/auth.service.js';
import type { RequestWithId } from '../../common/errors/request-id.js';
import { ReadingsService } from './readings.service.js';

// Readings and the timeline (architecture 5, M2-8). REGISTRY module; the machine scope applies
// (404 outside). Reading a machine's readings and timeline needs machines.view; recording
// readings.record; reviewing readings.review.

type Request = { auth?: RequestAuth } & RequestWithId;

function authOf(request: Request): RequestAuth {
  if (!request.auth) throw new Error('SessionGuard did not run');
  return request.auth;
}
const requestId = (request: Request) => request.requestId ?? 'unknown';
const uuid = new ParseUUIDPipe();

@Controller('machines')
@RequireModule('REGISTRY')
export class MachineReadingsController {
  constructor(@Inject(ReadingsService) private readonly readings: ReadingsService) {}

  @Get(':id/readings')
  @RequirePermission('machines.view')
  list(@Param('id', uuid) id: string, @Query() query: unknown, @Req() request: Request) {
    return this.readings.list(authOf(request), id, readingsQuerySchema.parse(query));
  }

  @Post(':id/readings')
  @HttpCode(201)
  @RequirePermission('readings.record')
  record(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.readings.recordReading(
      authOf(request),
      id,
      newReadingSchema.parse(body),
      requestId(request),
    );
  }

  @Get(':id/timeline')
  @RequirePermission('machines.view')
  timeline(@Param('id', uuid) id: string, @Query() query: unknown, @Req() request: Request) {
    return this.readings.timeline(authOf(request), id, timelineQuerySchema.parse(query));
  }
}

@Controller('readings')
@RequireModule('REGISTRY')
export class ReadingsController {
  constructor(@Inject(ReadingsService) private readonly readings: ReadingsService) {}

  /** Readings waiting for review across the caller's machines. */
  @Get()
  @RequirePermission('readings.review')
  toReview(@Query() query: unknown, @Req() request: Request) {
    return this.readings.toReview(authOf(request), readingsToReviewQuerySchema.parse(query));
  }

  @Patch(':id')
  @RequirePermission('readings.review')
  review(@Param('id', uuid) id: string, @Body() body: unknown, @Req() request: Request) {
    return this.readings.review(
      authOf(request),
      id,
      readingReviewSchema.parse(body),
      requestId(request),
    );
  }
}

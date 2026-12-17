import type { INestApplication } from '@nestjs/common';
import { ErrorFilter } from '../errors/error.filter.js';
import { requestIdMiddleware } from '../errors/request-id.js';

/** HTTP set-up shared by main.ts and the API tests, so tests run what production runs. */
export function configureApp(app: INestApplication): INestApplication {
  app.setGlobalPrefix('api/v1');
  app.use(requestIdMiddleware);
  app.useGlobalFilters(new ErrorFilter());
  return app;
}

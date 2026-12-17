import type { INestApplication } from '@nestjs/common';
import { originMiddleware } from '../auth/origin.js';
import type { AppConfig } from '../config/app-config.js';
import { ErrorFilter } from '../errors/error.filter.js';
import { requestIdMiddleware } from '../errors/request-id.js';

interface ExpressLike {
  set(setting: string, value: unknown): void;
}

/**
 * HTTP set-up shared by main.ts and the API tests, so tests run what production runs. With a
 * config: forwarded client addresses are trusted only from the configured proxies (rule 6),
 * and state-changing requests must come from the web app's origin (rule 3).
 */
export function configureApp(app: INestApplication, config?: AppConfig): INestApplication {
  app.setGlobalPrefix('api/v1');
  app.use(requestIdMiddleware);
  if (config) {
    const express = app.getHttpAdapter().getInstance() as ExpressLike;
    express.set('trust proxy', config.trustedProxies.length > 0 ? config.trustedProxies : false);
    app.use(originMiddleware(config.appOrigin));
  }
  app.useGlobalFilters(new ErrorFilter());
  return app;
}

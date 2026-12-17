import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Redis } from 'ioredis';
import { AppModule } from './app.module.js';
import { loadAppConfig } from './common/config/app-config.js';
import { createDbClients } from './common/db/prisma.js';
import { requireEnv } from './common/env.js';
import { configureApp } from './common/http/configure-app.js';

// The API process. Settings come only from the environment (deployed: Secrets Manager;
// locally: `start:local` passes the repo's .env to Node).

async function bootstrap(): Promise<void> {
  const config = loadAppConfig();
  const clients = createDbClients();
  // Commands fail at once while Redis is down, so the in-memory limiter takes over (8.2).
  const redis = new Redis(requireEnv('REDIS_URL'), {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });
  redis.on('error', () => undefined);
  const app = configureApp(
    await NestFactory.create(
      AppModule.register({
        app: clients.app,
        auth: clients.auth,
        config,
        redis,
        pwnedPasswordsUrl: requireEnv('PWNED_PASSWORDS_URL'),
      }),
    ),
    config,
  );
  await app.listen(Number(process.env['API_PORT'] ?? 3000));
}

await bootstrap();

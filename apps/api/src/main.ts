import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Redis } from 'ioredis';
import { AppModule } from './app.module.js';
import { AuthEmailKeyring } from './common/auth-email/keyring.js';
import { createAuthEmailQueue, enqueueAuthEmail } from './common/auth-email/queue.js';
import { loadAppConfig } from './common/config/app-config.js';
import { createDbClients } from './common/db/prisma.js';
import { requireEnv } from './common/env.js';
import { configureApp } from './common/http/configure-app.js';
import { ObjectStorage, storageConfigFromEnv } from './common/storage/object-storage.js';
import { createImportQueue, enqueueImport } from './modules/imports/import.job.js';

// The API process. Settings come only from the environment (deployed: Secrets Manager;
// locally: `start:local` passes the repo's .env to Node).

async function bootstrap(): Promise<void> {
  // Refuses to start on a bad or forbidden ALLOW_ADMIN_WITHOUT_MFA (D-071).
  const config = loadAppConfig();
  const clients = createDbClients();
  const storage = new ObjectStorage(storageConfigFromEnv());
  // Servers have their bucket made once at deployment (M2-13); local, test and CI make it here.
  if (['local', 'test', 'ci'].includes(config.appEnv)) await storage.ensureBucket();
  // Commands fail at once while Redis is down, so the in-memory limiter takes over (8.2).
  const redis = new Redis(requireEnv('REDIS_URL'), {
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
  });
  redis.on('error', () => undefined);
  // Sign-in emails: encrypted when queued (D-069); the worker sends them.
  const keyring = AuthEmailKeyring.fromEnv();
  const queue = createAuthEmailQueue({ redisUrl: requireEnv('REDIS_URL') });
  // Import dry runs run in the worker (M2-10).
  const imports = createImportQueue(requireEnv('REDIS_URL'));
  const app = configureApp(
    await NestFactory.create(
      AppModule.register({
        app: clients.app,
        auth: clients.auth,
        platform: clients.platform,
        storage,
        config,
        redis,
        pwnedPasswordsUrl: requireEnv('PWNED_PASSWORDS_URL'),
        keyring,
        enqueueAuthEmail: (id) => enqueueAuthEmail(queue, id),
        enqueueImport: (tenantId, batchId) => enqueueImport(imports, tenantId, batchId),
      }),
    ),
    config,
  );
  for (const warning of config.warnings) new Logger('Startup').warn(warning);
  await app.listen(Number(process.env['API_PORT'] ?? 3000));
}

await bootstrap();

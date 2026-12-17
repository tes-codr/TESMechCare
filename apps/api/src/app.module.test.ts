import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { AppModule } from './app.module.js';
import { AuditService } from './common/audit/audit.service.js';
import { AuthEmailKeyring } from './common/auth-email/keyring.js';
import { AuthService } from './common/auth/auth.service.js';
import { createDbClient } from './common/db/prisma.js';
import { HealthController } from './common/health/health.controller.js';
import { HealthService } from './common/health/health.service.js';
import { IdempotencyService } from './common/idempotency/idempotency.service.js';
import { SettingsService } from './common/settings/settings.service.js';

// Wiring only: Prisma clients connect lazily, so nothing here reaches a database.
const unusedDb = () =>
  createDbClient({ connectionString: 'postgresql://unused@127.0.0.1:1/unused' });
const appModule = () =>
  AppModule.register({
    app: unusedDb(),
    auth: unusedDb(),
    config: {
      appEnv: 'test',
      appOrigin: 'http://localhost:5173',
      trustedProxies: [],
      allowAdminWithoutMfa: true,
      warnings: [],
    },
    redis: null,
    pwnedPasswordsUrl: 'http://127.0.0.1:1/range/',
    keyring: AuthEmailKeyring.parse(`k1:${randomBytes(32).toString('base64')}`),
  });

describe('Nest dependency injection under Vitest', () => {
  it('injects HealthService into HealthController by constructor type', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [appModule()] }).compile();

    const controller = moduleRef.get(HealthController);

    expect(controller).toBeInstanceOf(HealthController);
    expect(moduleRef.get(HealthService)).toBeInstanceOf(HealthService);
    expect(controller.get()).toEqual({ status: 'ok' });
  });

  it('provides the foundation and auth services, with AuditService injected', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [appModule()] }).compile();
    const settings = moduleRef.get(SettingsService);
    expect(settings).toBeInstanceOf(SettingsService);
    expect((settings as unknown as { audit: unknown }).audit).toBe(moduleRef.get(AuditService));
    expect(moduleRef.get(IdempotencyService)).toBeInstanceOf(IdempotencyService);
    expect(moduleRef.get(AuthService)).toBeInstanceOf(AuthService);
  });
});

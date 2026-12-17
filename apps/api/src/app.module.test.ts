import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { AppModule } from './app.module.js';
import { HealthController } from './common/health/health.controller.js';
import { HealthService } from './common/health/health.service.js';
import { AuditService } from './common/audit/audit.service.js';
import { IdempotencyService } from './common/idempotency/idempotency.service.js';
import { SettingsService } from './common/settings/settings.service.js';

describe('Nest dependency injection under Vitest', () => {
  it('injects HealthService into HealthController by constructor type', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    const controller = moduleRef.get(HealthController);

    expect(controller).toBeInstanceOf(HealthController);
    expect(moduleRef.get(HealthService)).toBeInstanceOf(HealthService);
    expect(controller.get()).toEqual({ status: 'ok' });
  });

  it('provides the M1-5 foundation services, with AuditService injected into settings', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const settings = moduleRef.get(SettingsService);
    expect(settings).toBeInstanceOf(SettingsService);
    expect((settings as unknown as { audit: unknown }).audit).toBe(moduleRef.get(AuditService));
    expect(moduleRef.get(IdempotencyService)).toBeInstanceOf(IdempotencyService);
  });
});

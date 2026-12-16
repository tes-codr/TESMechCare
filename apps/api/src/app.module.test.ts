import 'reflect-metadata';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { AppModule } from './app.module.js';
import { HealthController } from './common/health/health.controller.js';
import { HealthService } from './common/health/health.service.js';

describe('Nest dependency injection under Vitest', () => {
  it('injects HealthService into HealthController by constructor type', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

    const controller = moduleRef.get(HealthController);

    expect(controller).toBeInstanceOf(HealthController);
    expect(moduleRef.get(HealthService)).toBeInstanceOf(HealthService);
    expect(controller.get()).toEqual({ status: 'ok' });
  });
});

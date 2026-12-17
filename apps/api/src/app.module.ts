import { Module } from '@nestjs/common';
import { AuditModule } from './common/audit/audit.module.js';
import { HealthController } from './common/health/health.controller.js';
import { HealthService } from './common/health/health.service.js';
import { IdempotencyModule } from './common/idempotency/idempotency.module.js';
import { SettingsModule } from './common/settings/settings.module.js';

@Module({
  imports: [AuditModule, SettingsModule, IdempotencyModule],
  controllers: [HealthController],
  providers: [HealthService],
})
export class AppModule {}

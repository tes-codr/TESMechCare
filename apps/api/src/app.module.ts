import { Module } from '@nestjs/common';
import { HealthController } from './common/health/health.controller.js';
import { HealthService } from './common/health/health.service.js';

@Module({
  controllers: [HealthController],
  providers: [HealthService],
})
export class AppModule {}

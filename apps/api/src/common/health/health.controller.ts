import { Controller, Get } from '@nestjs/common';
import { Public } from '../auth/session.guard.js';
import { HealthService, type HealthStatus } from './health.service.js';

@Controller('health')
@Public()
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  get(): HealthStatus {
    return this.health.check();
  }
}

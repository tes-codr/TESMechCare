import { type DynamicModule, Module } from '@nestjs/common';
import { AuditModule } from './common/audit/audit.module.js';
import { AuthModule } from './common/auth/auth.module.js';
import type { AuthServiceOptions } from './common/auth/auth.service.js';
import { FilesModule } from './common/files/files.module.js';
import { HealthController } from './common/health/health.controller.js';
import { HealthService } from './common/health/health.service.js';
import { IdempotencyModule } from './common/idempotency/idempotency.module.js';
import { SettingsModule } from './common/settings/settings.module.js';
import { AuditListModule } from './modules/audit/audit-list.module.js';
import { CatalogueModule } from './modules/catalogue/catalogue.module.js';
import { CustomersModule } from './modules/customers/customers.module.js';
import { ImportsModule } from './modules/imports/imports.module.js';
import { MachinesModule } from './modules/machines/machines.module.js';
import { PlatformModule } from './modules/platform/platform.module.js';

@Module({})
export class AppModule {
  /** Database clients, Redis and settings come from the caller: main.ts or a test. */
  static register(options: AuthServiceOptions): DynamicModule {
    return {
      module: AppModule,
      imports: [
        AuditModule,
        SettingsModule,
        IdempotencyModule,
        AuthModule.register(options),
        PlatformModule,
        AuditListModule,
        FilesModule,
        CatalogueModule,
        CustomersModule,
        MachinesModule,
        ImportsModule,
      ],
      controllers: [HealthController],
      providers: [HealthService],
    };
  }
}

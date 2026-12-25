import { Module } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service.js';
import { AUTH_SERVICE_OPTIONS } from '../../common/auth/auth.module.js';
import type { AuthServiceOptions } from '../../common/auth/auth.service.js';
import { CatalogueModule } from '../catalogue/catalogue.module.js';
import { CatalogueService } from '../catalogue/catalogue.service.js';
import { CustomersModule } from '../customers/customers.module.js';
import { CustomersService } from '../customers/customers.service.js';
import { MachinesModule } from '../machines/machines.module.js';
import { MachinesService } from '../machines/machines.service.js';
import { ImportPlanner } from './import-planner.js';
import { ExportsController, ImportsController } from './imports.controller.js';
import { ImportsService } from './imports.service.js';

// Import and export (M2-10): customers and machines from CSV, with a dry run in the worker and
// one commit; exports in the caller's scope. Records are written through their modules' services.

@Module({
  imports: [CatalogueModule, CustomersModule, MachinesModule],
  controllers: [ImportsController, ExportsController],
  providers: [
    {
      provide: ImportPlanner,
      useFactory: (
        customers: CustomersService,
        catalogue: CatalogueService,
        machines: MachinesService,
      ) => new ImportPlanner(customers, catalogue, machines),
      inject: [CustomersService, CatalogueService, MachinesService],
    },
    {
      provide: ImportsService,
      useFactory: (options: AuthServiceOptions, audit: AuditService, planner: ImportPlanner) =>
        new ImportsService(options, audit, planner),
      inject: [AUTH_SERVICE_OPTIONS, AuditService, ImportPlanner],
    },
  ],
  exports: [ImportPlanner],
})
export class ImportsModule {}

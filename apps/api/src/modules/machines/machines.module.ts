import { Module } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service.js';
import { AUTH_SERVICE_OPTIONS } from '../../common/auth/auth.module.js';
import type { AuthServiceOptions } from '../../common/auth/auth.service.js';
import { FilesModule } from '../../common/files/files.module.js';
import { FilesService } from '../../common/files/files.service.js';
import { CatalogueModule } from '../catalogue/catalogue.module.js';
import { CatalogueService } from '../catalogue/catalogue.service.js';
import { CustomersModule } from '../customers/customers.module.js';
import { CustomersService } from '../customers/customers.service.js';
import { MachineComponentsController, MachinesController } from './machines.controller.js';
import { MachinesService } from './machines.service.js';
import { MachineOwnershipController, OwnershipChangesController } from './ownership.controller.js';
import { OwnershipRules } from './ownership.rules.js';
import { OwnershipService } from './ownership.service.js';

// Machines (M2-6): registration, approval and the machine passport; ownership, distributor,
// replace and retire (M2-7). Customers, sites and models
// come through their modules' exported services; documents through the files service.

@Module({
  imports: [CatalogueModule, CustomersModule, FilesModule],
  controllers: [
    MachinesController,
    MachineComponentsController,
    MachineOwnershipController,
    OwnershipChangesController,
  ],
  providers: [
    {
      provide: MachinesService,
      useFactory: (
        options: AuthServiceOptions,
        audit: AuditService,
        customers: CustomersService,
        catalogue: CatalogueService,
        files: FilesService,
      ) => new MachinesService(options, audit, customers, catalogue, files),
      inject: [
        AUTH_SERVICE_OPTIONS,
        AuditService,
        CustomersService,
        CatalogueService,
        FilesService,
      ],
    },
    {
      provide: OwnershipService,
      useFactory: (
        options: AuthServiceOptions,
        audit: AuditService,
        machines: MachinesService,
        customers: CustomersService,
      ) => new OwnershipService(options, audit, machines, customers, new OwnershipRules(audit)),
      inject: [AUTH_SERVICE_OPTIONS, AuditService, MachinesService, CustomersService],
    },
  ],
  exports: [MachinesService],
})
export class MachinesModule {}

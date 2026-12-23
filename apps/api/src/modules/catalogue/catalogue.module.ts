import { Module } from '@nestjs/common';
import { FilesModule } from '../../common/files/files.module.js';
import { AuditService } from '../../common/audit/audit.service.js';
import { AUTH_SERVICE_OPTIONS } from '../../common/auth/auth.module.js';
import type { AuthServiceOptions } from '../../common/auth/auth.service.js';
import {
  AttachmentsController,
  ComponentsController,
  ManufacturersController,
  ModelsController,
  ReadingParametersController,
} from './catalogue.controller.js';
import { CatalogueService } from './catalogue.service.js';

// The catalogue (M2-3): manufacturers, product models and components, reading parameters.

@Module({
  imports: [FilesModule],
  controllers: [
    ManufacturersController,
    ModelsController,
    ComponentsController,
    ReadingParametersController,
    AttachmentsController,
  ],
  providers: [
    {
      provide: CatalogueService,
      useFactory: (options: AuthServiceOptions, audit: AuditService) =>
        new CatalogueService(options, audit),
      inject: [AUTH_SERVICE_OPTIONS, AuditService],
    },
  ],
  exports: [CatalogueService],
})
export class CatalogueModule {}

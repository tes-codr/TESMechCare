import { Module } from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import { AUTH_SERVICE_OPTIONS } from '../auth/auth.module.js';
import type { AuthServiceOptions } from '../auth/auth.service.js';
import { SettingsService } from '../settings/settings.service.js';
import { FilesController } from './files.controller.js';
import { FilesService } from './files.service.js';

// Files (M2-5): uploads, downloads and the documents attached to records.

@Module({
  controllers: [FilesController],
  providers: [
    {
      provide: FilesService,
      useFactory: (options: AuthServiceOptions, audit: AuditService, settings: SettingsService) =>
        new FilesService(options, audit, settings),
      inject: [AUTH_SERVICE_OPTIONS, AuditService, SettingsService],
    },
  ],
  exports: [FilesService],
})
export class FilesModule {}

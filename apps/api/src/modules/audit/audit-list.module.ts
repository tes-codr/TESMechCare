import { Module } from '@nestjs/common';
import { AUTH_SERVICE_OPTIONS } from '../../common/auth/auth.module.js';
import { AuthService, type AuthServiceOptions } from '../../common/auth/auth.service.js';
import { AuditController, PlatformAuditController } from './audit.controller.js';
import { AuditListService } from './audit-list.service.js';

// Audit lists (M1-12): read-only lists for tenant admins and TES admins.

@Module({
  controllers: [AuditController, PlatformAuditController],
  providers: [
    {
      provide: AuditListService,
      useFactory: (options: AuthServiceOptions, auth: AuthService) =>
        new AuditListService(options, auth),
      inject: [AUTH_SERVICE_OPTIONS, AuthService],
    },
  ],
})
export class AuditListModule {}

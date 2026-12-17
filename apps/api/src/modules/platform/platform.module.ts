import { Module } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service.js';
import { AUTH_SERVICE_OPTIONS } from '../../common/auth/auth.module.js';
import type { AuthServiceOptions } from '../../common/auth/auth.service.js';
import { SettingsService } from '../../common/settings/settings.service.js';
import { InvitationsService } from './invitations.service.js';
import { MembershipsController } from './memberships.controller.js';

// The platform module (architecture 2.2): tenants, memberships, roles and invitations. M1-8
// adds invitations; the rest arrives with M1-10 and M1-11.

@Module({
  controllers: [MembershipsController],
  providers: [
    {
      provide: InvitationsService,
      useFactory: (options: AuthServiceOptions, audit: AuditService, settings: SettingsService) =>
        new InvitationsService(options, audit, settings),
      inject: [AUTH_SERVICE_OPTIONS, AuditService, SettingsService],
    },
  ],
  exports: [InvitationsService],
})
export class PlatformModule {}

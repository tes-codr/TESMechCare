import { Module } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service.js';
import { AUTH_SERVICE_OPTIONS } from '../../common/auth/auth.module.js';
import type { AuthServiceOptions } from '../../common/auth/auth.service.js';
import { SettingsService } from '../../common/settings/settings.service.js';
import { InvitationsService } from './invitations.service.js';
import { MembershipsController } from './memberships.controller.js';
import {
  DistributorsController,
  OrgUnitsController,
  TeamsController,
} from './organisation.controller.js';
import { OrganisationService } from './organisation.service.js';
import { PeopleService } from './people.service.js';
import { TenantAdminService } from './tenant-admin.service.js';
import {
  PlatformSettingsController,
  PlatformTenantsController,
  TenantController,
} from './tenants.controller.js';
import { TenantsService } from './tenants.service.js';

// The platform module (architecture 2.2): tenants, modules, memberships, roles and
// invitations. M1-8 added invitations, M1-10 tenants, modules and settings, M1-11 people,
// distributors, teams and org units. Only this module uses the mc_platform client.

type Deps = [AuthServiceOptions, AuditService, SettingsService];
const deps = [AUTH_SERVICE_OPTIONS, AuditService, SettingsService];

@Module({
  controllers: [
    MembershipsController,
    DistributorsController,
    TeamsController,
    OrgUnitsController,
    PlatformTenantsController,
    PlatformSettingsController,
    TenantController,
  ],
  providers: [
    {
      provide: InvitationsService,
      useFactory: (...[options, audit, settings]: Deps) =>
        new InvitationsService(options, audit, settings),
      inject: deps,
    },
    {
      provide: PeopleService,
      useFactory: (
        options: AuthServiceOptions,
        audit: AuditService,
        invitations: InvitationsService,
      ) => new PeopleService(options, audit, invitations),
      inject: [AUTH_SERVICE_OPTIONS, AuditService, InvitationsService],
    },
    {
      provide: OrganisationService,
      useFactory: (options: AuthServiceOptions, audit: AuditService) =>
        new OrganisationService(options, audit),
      inject: [AUTH_SERVICE_OPTIONS, AuditService],
    },
    {
      provide: TenantsService,
      useFactory: (...[options, audit, settings]: Deps) =>
        new TenantsService(options, audit, settings),
      inject: deps,
    },
    {
      provide: TenantAdminService,
      useFactory: (...[options, audit, settings]: Deps) =>
        new TenantAdminService(options, audit, settings),
      inject: deps,
    },
  ],
  exports: [InvitationsService],
})
export class PlatformModule {}

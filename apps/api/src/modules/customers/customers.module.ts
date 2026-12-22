import { Module } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service.js';
import { AUTH_SERVICE_OPTIONS } from '../../common/auth/auth.module.js';
import type { AuthServiceOptions } from '../../common/auth/auth.service.js';
import {
  ContactsController,
  CustomersController,
  RelationshipsController,
  SitesController,
} from './customers.controller.js';
import { CustomersService } from './customers.service.js';

// Customers (M2-4): customers, sites, contacts, relationships and external IDs.

@Module({
  controllers: [CustomersController, SitesController, ContactsController, RelationshipsController],
  providers: [
    {
      provide: CustomersService,
      useFactory: (options: AuthServiceOptions, audit: AuditService) =>
        new CustomersService(options, audit),
      inject: [AUTH_SERVICE_OPTIONS, AuditService],
    },
  ],
  exports: [CustomersService],
})
export class CustomersModule {}

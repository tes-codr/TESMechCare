import { Module } from '@nestjs/common';
import { AuditService } from '../../common/audit/audit.service.js';
import { AUTH_SERVICE_OPTIONS } from '../../common/auth/auth.module.js';
import type { AuthServiceOptions } from '../../common/auth/auth.service.js';
import {
  ContactsController,
  CustomerPeopleController,
  CustomerPersonController,
  CustomersController,
  RelationshipsController,
  SitesController,
} from './customers.controller.js';
import { CustomerPeopleService } from './customer-people.service.js';
import { CustomersService } from './customers.service.js';

// Customers (M2-4): customers, sites, contacts, relationships and external IDs; their people
// (M2-11).

@Module({
  controllers: [
    CustomersController,
    SitesController,
    ContactsController,
    RelationshipsController,
    CustomerPeopleController,
    CustomerPersonController,
  ],
  providers: [
    {
      provide: CustomersService,
      useFactory: (options: AuthServiceOptions, audit: AuditService) =>
        new CustomersService(options, audit),
      inject: [AUTH_SERVICE_OPTIONS, AuditService],
    },
    {
      provide: CustomerPeopleService,
      useFactory: (options: AuthServiceOptions, audit: AuditService, customers: CustomersService) =>
        new CustomerPeopleService(options, audit, customers),
      inject: [AUTH_SERVICE_OPTIONS, AuditService, CustomersService],
    },
  ],
  exports: [CustomersService],
})
export class CustomersModule {}

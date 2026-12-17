import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { PermissionGuard, PlatformPermissionGuard } from '../access/require-permission.js';
import { AuditService } from '../audit/audit.service.js';
import { AccountLinksController } from './account-links.controller.js';
import { AccountLinksService } from './account-links.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService, type AuthServiceOptions } from './auth.service.js';
import { SessionGuard } from './session.guard.js';

// The auth module (architecture 2.1) and the global request pipeline guards, in order:
// session and tenant (steps 1-2), then tenant permissions and TES admin permissions (step 4).
// Steps 3 (module entitlement) and 5 (record scope) join in later tasks.

/** The database clients, keyring and queue the auth and platform services share. */
export const AUTH_SERVICE_OPTIONS = Symbol('AUTH_SERVICE_OPTIONS');

@Module({})
export class AuthModule {
  static register(options: AuthServiceOptions): DynamicModule {
    return {
      module: AuthModule,
      global: true,
      controllers: [AuthController, AccountLinksController],
      providers: [
        { provide: AUTH_SERVICE_OPTIONS, useValue: options },
        {
          provide: AuthService,
          useFactory: (audit: AuditService) => new AuthService(options, audit),
          inject: [AuditService],
        },
        {
          provide: AccountLinksService,
          useFactory: (auth: AuthService, audit: AuditService) =>
            new AccountLinksService(options, auth, audit),
          inject: [AuthService, AuditService],
        },
        { provide: APP_GUARD, useClass: SessionGuard },
        { provide: APP_GUARD, useClass: PermissionGuard },
        { provide: APP_GUARD, useClass: PlatformPermissionGuard },
      ],
      exports: [AuthService, AccountLinksService, AUTH_SERVICE_OPTIONS],
    };
  }
}

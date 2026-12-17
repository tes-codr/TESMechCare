import { type DynamicModule, Module } from '@nestjs/common';
import { APP_GUARD, Reflector } from '@nestjs/core';
import { ModuleGuard } from '../access/modules.js';
import { PermissionGuard, PlatformPermissionGuard } from '../access/require-permission.js';
import { AuditService } from '../audit/audit.service.js';
import { AccountLinksController } from './account-links.controller.js';
import { AccountLinksService } from './account-links.service.js';
import { AuthController } from './auth.controller.js';
import { AuthService, type AuthServiceOptions } from './auth.service.js';
import { SessionGuard } from './session.guard.js';

// The auth module (architecture 2.1) and the global request pipeline guards, in order:
// session and tenant (steps 1-2), module entitlement (step 3, M1-10), then tenant permissions
// and TES admin permissions (step 4). Step 5 (record scope) is applied by each service.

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
        {
          provide: APP_GUARD,
          useFactory: (reflector: Reflector) => new ModuleGuard(reflector, options.app),
          inject: [Reflector],
        },
        { provide: APP_GUARD, useClass: PermissionGuard },
        { provide: APP_GUARD, useClass: PlatformPermissionGuard },
      ],
      exports: [AuthService, AccountLinksService, AUTH_SERVICE_OPTIONS],
    };
  }
}

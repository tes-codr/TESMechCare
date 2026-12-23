import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { Controller, Get, type Type } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { ModulesContainer, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { describe, expect, it } from 'vitest';
import { AppModule } from './app.module.js';
import { routeDeclaration } from './common/access/modules.js';
import {
  PERMISSION_METADATA,
  PLATFORM_PERMISSION_METADATA,
} from './common/access/require-permission.js';
import { AuditService } from './common/audit/audit.service.js';
import { AuthEmailKeyring } from './common/auth-email/keyring.js';
import { AuthService } from './common/auth/auth.service.js';
import { createDbClient } from './common/db/prisma.js';
import { ObjectStorage } from './common/storage/object-storage.js';
import { HealthController } from './common/health/health.controller.js';
import { HealthService } from './common/health/health.service.js';
import { IdempotencyService } from './common/idempotency/idempotency.service.js';
import { SettingsService } from './common/settings/settings.service.js';

// Wiring only: Prisma clients connect lazily, so nothing here reaches a database.
const unusedDb = () =>
  createDbClient({ connectionString: 'postgresql://unused@127.0.0.1:1/unused' });
const appModule = () =>
  AppModule.register({
    app: unusedDb(),
    auth: unusedDb(),
    platform: unusedDb(),
    storage: new ObjectStorage({
      endpoint: 'http://127.0.0.1:1',
      publicEndpoint: 'http://127.0.0.1:1',
      region: 'ap-south-1',
      bucket: 'unused',
      accessKeyId: 'unused',
      secretAccessKey: 'unused',
      forcePathStyle: true,
      linkSeconds: 60,
    }),
    config: {
      appEnv: 'test',
      appOrigin: 'http://localhost:5173',
      trustedProxies: [],
      allowAdminWithoutMfa: true,
      warnings: [],
    },
    redis: null,
    pwnedPasswordsUrl: 'http://127.0.0.1:1/range/',
    keyring: AuthEmailKeyring.parse(`k1:${randomBytes(32).toString('base64')}`),
  });

describe('Nest dependency injection under Vitest', () => {
  it('injects HealthService into HealthController by constructor type', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [appModule()] }).compile();

    const controller = moduleRef.get(HealthController);

    expect(controller).toBeInstanceOf(HealthController);
    expect(moduleRef.get(HealthService)).toBeInstanceOf(HealthService);
    expect(controller.get()).toEqual({ status: 'ok' });
  });

  it('provides the foundation and auth services, with AuditService injected', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [appModule()] }).compile();
    const settings = moduleRef.get(SettingsService);
    expect(settings).toBeInstanceOf(SettingsService);
    expect((settings as unknown as { audit: unknown }).audit).toBe(moduleRef.get(AuditService));
    expect(moduleRef.get(IdempotencyService)).toBeInstanceOf(IdempotencyService);
    expect(moduleRef.get(AuthService)).toBeInstanceOf(AuthService);
  });
});

interface Route {
  name: string;
  path: string;
  handler: (...args: unknown[]) => unknown;
  controller: Type;
}

/** Every route handler of every controller in the app, read from Nest's metadata. */
function routesOf(controllers: Type[]): Route[] {
  return controllers.flatMap((controller) => {
    const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
    const proto = controller.prototype as Record<string, unknown>;
    return Object.getOwnPropertyNames(proto)
      .map((name) => ({ name, handler: proto[name] }))
      .filter(
        (m): m is { name: string; handler: (...args: unknown[]) => unknown } =>
          typeof m.handler === 'function' &&
          Reflect.getMetadata(METHOD_METADATA, m.handler) !== undefined,
      )
      .map(({ name, handler }) => ({
        name: `${controller.name}.${name}`,
        path: `${base}/${String(Reflect.getMetadata(PATH_METADATA, handler) ?? '')}`,
        handler,
        controller,
      }));
  });
}

async function appControllers(): Promise<Type[]> {
  const moduleRef = await Test.createTestingModule({ imports: [appModule()] }).compile();
  const modules = moduleRef.get(ModulesContainer);
  return [...modules.values()].flatMap((m) =>
    [...m.controllers.values()].map((wrapper) => wrapper.metatype as Type),
  );
}

describe('AC-011, BRD 7.3 step 3: every protected endpoint declares its module or core (M1-10 rule 6)', () => {
  const reflector = new Reflector();
  const declaration = (route: Route) =>
    routeDeclaration(reflector, [route.handler, route.controller]);

  it('no route declares neither', async () => {
    const routes = routesOf(await appControllers());
    expect(routes.length).toBeGreaterThan(20);
    expect(routes.filter((r) => declaration(r) === undefined).map((r) => r.name)).toEqual([]);
  });

  it('the check finds a route that declares neither', () => {
    @Controller('undeclared')
    class Undeclared {
      @Get()
      get() {
        return {};
      }
    }
    expect(routesOf([Undeclared]).map(declaration)).toEqual([undefined]);
  });

  it('D-068 (3): /platform routes need a platform permission, /tenant routes a tenant permission', async () => {
    const routes = routesOf(await appControllers());
    const platform = routes.filter((r) => r.path.startsWith('platform/'));
    const tenant = routes.filter((r) => r.path.startsWith('tenant'));
    expect(platform.length).toBeGreaterThanOrEqual(8);
    expect(tenant.length).toBe(5);
    for (const r of platform) {
      expect(reflector.get(PLATFORM_PERMISSION_METADATA, r.handler), r.name).toBeDefined();
      expect(reflector.get(PERMISSION_METADATA, r.handler), r.name).toBeUndefined();
    }
    for (const r of tenant) {
      expect(reflector.get(PERMISSION_METADATA, r.handler), r.name).toBeDefined();
      expect(reflector.get(PLATFORM_PERMISSION_METADATA, r.handler), r.name).toBeUndefined();
    }
  });
});

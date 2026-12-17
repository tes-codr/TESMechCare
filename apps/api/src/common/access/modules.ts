import { type CanActivate, type ExecutionContext, SetMetadata } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import { PUBLIC_ROUTE } from '../auth/session.guard.js';
import type { DbClient, Tx } from '../db/prisma.js';
import { withTenant } from '../db/transactions.js';
import { AppError } from '../errors/app-error.js';
import type { RequestAccess } from './require-permission.js';

// Request pipeline step 3 (architecture 4.1, BRD 7.3): every protected endpoint declares the
// module(s) it belongs to with @RequireModule, or @Core() for platform, account and tenant
// administration endpoints that every tenant has. For a module endpoint the module and all its
// dependencies must be active for the session's tenant, read from the database on every
// request; otherwise 403 MODULE_NOT_ENTITLED. An endpoint that declares neither is refused
// (and a test fails, app.module.test.ts). Turning a module off never deletes data (D-005).

export const MODULE_METADATA = 'machinecare:modules';
export const CORE_METADATA = 'machinecare:core';

/** Modules that can be turned on in V1 (BRD 24); the rest of the catalogue stays off. */
export const V1_MODULES = [
  'REGISTRY',
  'CUSTOMER',
  'INSTALLATION',
  'WARRANTY',
  'SERVICE',
  'MAINTENANCE',
  'AMC',
  'SPARES',
  'PORTAL',
  'ANALYTICS',
] as const;
export type ModuleCode = (typeof V1_MODULES)[number];

export const RequireModule = (...modules: [ModuleCode, ...ModuleCode[]]) =>
  SetMetadata(MODULE_METADATA, modules);
export const Core = () => SetMetadata(CORE_METADATA, true);

export interface CatalogueModule {
  code: string;
  name: string;
  dependsOn: string[];
}

/** The catalogue (module_catalogue; readable by mc_app and mc_platform). */
export async function readCatalogue(tx: Tx): Promise<CatalogueModule[]> {
  const rows = await tx.$queryRaw<{ code: string; name: string; depends_on: string[] }[]>`
    SELECT code, name, depends_on FROM app.module_catalogue ORDER BY code`;
  return rows.map((r) => ({ code: r.code, name: r.name, dependsOn: r.depends_on }));
}

/** Whether `code` and everything it depends on, directly or not, is in `active`. */
export function entitled(
  code: string,
  active: ReadonlySet<string>,
  catalogue: readonly CatalogueModule[],
  seen = new Set<string>(),
): boolean {
  if (!active.has(code) || seen.has(code)) return active.has(code);
  seen.add(code);
  const entry = catalogue.find((m) => m.code === code);
  return (entry?.dependsOn ?? []).every((d) => entitled(d, active, catalogue, seen));
}

type Target = Parameters<Reflector['getAllAndOverride']>[1][number];

/** What a route declares: its modules, 'core', 'public', or undefined (a defect). */
export function routeDeclaration(
  reflector: Reflector,
  targets: Target[],
): readonly string[] | 'core' | 'public' | undefined {
  if (reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE, targets)) return 'public';
  const modules = reflector.getAllAndOverride<string[] | undefined>(MODULE_METADATA, targets);
  if (modules && modules.length > 0) return modules;
  if (reflector.getAllAndOverride<boolean>(CORE_METADATA, targets)) return 'core';
  return undefined;
}

export class ModuleGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly app: DbClient,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const declared = routeDeclaration(this.reflector, [context.getHandler(), context.getClass()]);
    if (declared === 'public' || declared === 'core') return true;
    if (declared === undefined) {
      throw new AppError('INTERNAL_ERROR', 'This endpoint declares no module');
    }
    const access = context.switchToHttp().getRequest<{ access?: RequestAccess }>().access;
    // Module endpoints are tenant endpoints: a TES admin session never reaches them.
    if (access?.kind !== 'tenant') {
      throw new AppError('PERMISSION_DENIED', 'Permission denied');
    }
    const { active, catalogue } = await withTenant(this.app, access.tenantId, async (tx) => {
      const rows = await tx.$queryRaw<{ module_code: string }[]>`
        SELECT module_code FROM app.tenant_modules WHERE state = 'active'`;
      return {
        active: new Set(rows.map((r) => r.module_code)),
        catalogue: await readCatalogue(tx),
      };
    });
    const missing = declared.filter((code) => !entitled(code, active, catalogue));
    if (missing.length > 0) {
      throw new AppError(
        'MODULE_NOT_ENTITLED',
        'Your organisation does not have this module turned on',
        { modules: missing },
      );
    }
    return true;
  }
}

import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '../../generated/prisma/client.js';
import { requireEnv } from '../env.js';
import { assertLocalDatabaseUrl } from './test-database-guard.js';

// The only place that creates Prisma clients. Each database role gets its own client and
// connection pool (docs/architecture.md 3.12). Code outside src/common/db cannot import
// the generated client or the drivers (ESLint, OD-18).

export type DbClient = PrismaClient;
export type Tx = Prisma.TransactionClient;

export interface DbClientOptions {
  connectionString: string;
  /** Pool size; tests use small pools to force connection reuse. */
  maxConnections?: number;
}

export function createDbClient({ connectionString, maxConnections }: DbClientOptions): DbClient {
  const adapter = new PrismaPg(
    maxConnections === undefined ? { connectionString } : { connectionString, max: maxConnections },
  );
  return new PrismaClient({ adapter });
}

/** One client per runtime role. mc_owner and mc_admin_cli are never used by the running app. */
export interface DbClients {
  app: DbClient;
  auth: DbClient;
  platform: DbClient;
  dispatch: DbClient;
}

const ROLE_URLS = {
  app: ['DATABASE_URL', 'mc_app', 'MC_APP_PASSWORD'],
  auth: ['DATABASE_AUTH_URL', 'mc_auth', 'MC_AUTH_PASSWORD'],
  platform: ['DATABASE_PLATFORM_URL', 'mc_platform', 'MC_PLATFORM_PASSWORD'],
  dispatch: ['DATABASE_DISPATCH_URL', 'mc_dispatch', 'MC_DISPATCH_PASSWORD'],
} as const;

/**
 * Connection strings for the running app. Deployed environments set DATABASE_*_URL. In local,
 * test and CI runs (APP_ENV) without them, they are built from the role passwords for
 * LOCAL_DATABASE (default machinecare) on 127.0.0.1:54320, and must pass the local guard.
 */
export function databaseUrls(
  env: NodeJS.ProcessEnv = process.env,
): Record<keyof DbClients, string> {
  const local = ['local', 'test', 'ci'].includes(env['APP_ENV'] ?? '');
  const database = env['LOCAL_DATABASE'] ?? 'machinecare';
  const entries = Object.entries(ROLE_URLS).map(([role, [urlVariable, user, passwordVariable]]) => {
    const given = env[urlVariable];
    if (given || !local) return [role, requireEnv(urlVariable, env)];
    const password = encodeURIComponent(requireEnv(passwordVariable, env));
    const url = `postgresql://${user}:${password}@127.0.0.1:54320/${encodeURIComponent(database)}`;
    assertLocalDatabaseUrl(url, 'connect the local app to', env);
    return [role, url];
  });
  return Object.fromEntries(entries) as Record<keyof DbClients, string>;
}

export function createDbClients(env: NodeJS.ProcessEnv = process.env): DbClients {
  const urls = databaseUrls(env);
  return {
    app: createDbClient({ connectionString: urls.app }),
    auth: createDbClient({ connectionString: urls.auth }),
    platform: createDbClient({ connectionString: urls.platform }),
    dispatch: createDbClient({ connectionString: urls.dispatch }),
  };
}

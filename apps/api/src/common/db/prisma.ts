import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient, type Prisma } from '../../generated/prisma/client.js';
import { requireEnv } from '../env.js';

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

export function createDbClients(env: NodeJS.ProcessEnv = process.env): DbClients {
  const required = (name: string): string => requireEnv(name, env);
  return {
    app: createDbClient({ connectionString: required('DATABASE_URL') }),
    auth: createDbClient({ connectionString: required('DATABASE_AUTH_URL') }),
    platform: createDbClient({ connectionString: required('DATABASE_PLATFORM_URL') }),
    dispatch: createDbClient({ connectionString: required('DATABASE_DISPATCH_URL') }),
  };
}

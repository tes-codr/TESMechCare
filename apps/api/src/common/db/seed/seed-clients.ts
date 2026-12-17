import { requireEnv } from '../../env.js';
import { createDbClient } from '../prisma.js';
import { assertSeedDatabaseUrl } from '../test-database-guard.js';
import type { SeedClients, SeedPasswords } from './local-seed.js';

// Connections and passwords for the local seed, from .env only. Every connection string passes
// the seed guard (local host and port; machinecare or machinecare_test) before any client is
// created, so the seed can never reach another database.

const ROLES = {
  owner: ['mc_owner', 'MC_OWNER_PASSWORD'],
  app: ['mc_app', 'MC_APP_PASSWORD'],
  auth: ['mc_auth', 'MC_AUTH_PASSWORD'],
  platform: ['mc_platform', 'MC_PLATFORM_PASSWORD'],
} as const;

export function seedUrls(
  database: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<keyof SeedClients, string> {
  const urls = Object.fromEntries(
    Object.entries(ROLES).map(([role, [user, passwordVariable]]) => {
      const password = encodeURIComponent(requireEnv(passwordVariable, env));
      return [
        role,
        `postgresql://${user}:${password}@127.0.0.1:54320/${encodeURIComponent(database)}`,
      ];
    }),
  ) as Record<keyof SeedClients, string>;
  Object.values(urls).forEach((url) => assertSeedDatabaseUrl(url, env));
  return urls;
}

export function createSeedClients(
  database: string,
  env: NodeJS.ProcessEnv = process.env,
): SeedClients {
  const urls = seedUrls(database, env);
  return {
    owner: createDbClient({ connectionString: urls.owner, maxConnections: 1 }),
    app: createDbClient({ connectionString: urls.app, maxConnections: 1 }),
    auth: createDbClient({ connectionString: urls.auth, maxConnections: 1 }),
    platform: createDbClient({ connectionString: urls.platform, maxConnections: 1 }),
  };
}

export function seedPasswords(env: NodeJS.ProcessEnv = process.env): SeedPasswords {
  return {
    user: requireEnv('SEED_USER_PASSWORD', env),
    tesAdmin: requireEnv('SEED_TES_ADMIN_PASSWORD', env),
  };
}

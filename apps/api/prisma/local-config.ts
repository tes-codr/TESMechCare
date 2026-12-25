import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'prisma/config';

// Shared by prisma.config.ts (development database) and prisma.test.config.ts (test database).
// Migrations run as mc_owner. Other environments set DATABASE_OWNER_URL and
// SHADOW_DATABASE_URL; locally the URLs are built from the passwords in the repo's .env, so
// no password is ever written in a committed file (D-065). The shadow database exists only
// locally and in CI.

const envFile = resolve(process.cwd(), '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value || value === 'CHANGE_ME') throw new Error(`Missing environment variable ${name}`);
  return value;
}

function localUrl(database: string): string {
  const password = encodeURIComponent(requireEnv('MC_OWNER_PASSWORD'));
  // 127.0.0.1, not localhost: Docker publishes the port on 127.0.0.1 only (D-065).
  return `postgresql://mc_owner:${password}@127.0.0.1:54320/${database}`;
}

export function prismaConfigFor(database: 'machinecare' | 'machinecare_test') {
  // `prisma generate` needs no database, so it must work without any password set.
  const needsDatabase = !process.argv.includes('generate');
  return defineConfig({
    schema: 'prisma/schema.prisma',
    // PRISMA_MIGRATIONS_DIR is set only by the no-op migration test, which works on a
    // temporary copy so the repo's migrations folder is never written by a test.
    migrations: { path: process.env['PRISMA_MIGRATIONS_DIR'] ?? 'prisma/migrations' },
    ...(needsDatabase && {
      datasource: {
        url: process.env['DATABASE_OWNER_URL'] ?? localUrl(database),
        // A server sets DATABASE_OWNER_URL only: no shadow database, so `migrate dev` cannot
        // run there; `migrate deploy` never needs one.
        shadowDatabaseUrl:
          process.env['SHADOW_DATABASE_URL'] ??
          (process.env['DATABASE_OWNER_URL'] ? undefined : localUrl('machinecare_shadow')),
      },
    }),
  });
}

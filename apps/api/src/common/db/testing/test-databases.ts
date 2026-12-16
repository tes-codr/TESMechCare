import pg from 'pg';
import { requireEnv } from '../../env.js';
import { assertShadowDatabaseUrl, assertTestDatabaseUrl } from '../test-database-guard.js';

// Connection strings for database tests. Locally they are built from the passwords in the
// repo's .env (loaded by vitest.db.config.ts); a missing password stops with an error that
// names the variable. TEST_DATABASE_*_URL overrides them (CI, M1-3). Each one passes the
// test-database guard before any connection is opened; a wrong name or port stops the run.

const roles = {
  owner: ['TEST_DATABASE_OWNER_URL', 'mc_owner', 'MC_OWNER_PASSWORD'],
  app: ['TEST_DATABASE_URL', 'mc_app', 'MC_APP_PASSWORD'],
  auth: ['TEST_DATABASE_AUTH_URL', 'mc_auth', 'MC_AUTH_PASSWORD'],
  platform: ['TEST_DATABASE_PLATFORM_URL', 'mc_platform', 'MC_PLATFORM_PASSWORD'],
  dispatch: ['TEST_DATABASE_DISPATCH_URL', 'mc_dispatch', 'MC_DISPATCH_PASSWORD'],
} as const;

export type TestRole = keyof typeof roles;

function localUrl(user: string, passwordVariable: string, database: string): string {
  const password = encodeURIComponent(requireEnv(passwordVariable));
  // 127.0.0.1, not localhost: Docker publishes the port on 127.0.0.1 only (D-065).
  return `postgresql://${user}:${password}@127.0.0.1:54320/${database}`;
}

export function testDatabaseUrl(role: TestRole): string {
  const [urlVariable, user, passwordVariable] = roles[role];
  const url = process.env[urlVariable] ?? localUrl(user, passwordVariable, 'machinecare_test');
  assertTestDatabaseUrl(url);
  return url;
}

export function testShadowDatabaseUrl(): string {
  const url =
    process.env['TEST_SHADOW_DATABASE_URL'] ??
    localUrl('mc_owner', 'MC_OWNER_PASSWORD', 'machinecare_shadow');
  assertShadowDatabaseUrl(url);
  return url;
}

/** Pools with one connection each, so consecutive transactions reuse the same connection. */
export function testPools(): Record<TestRole, pg.Pool> {
  const entries = (Object.keys(roles) as TestRole[]).map(
    (role) => [role, new pg.Pool({ connectionString: testDatabaseUrl(role), max: 1 })] as const,
  );
  return Object.fromEntries(entries) as Record<TestRole, pg.Pool>;
}

import pg from 'pg';
import { testDatabaseUrl } from './test-databases.js';

// Vitest global setup for `pnpm test:db` (M1-3). Database tests are never skipped: if the test
// database cannot be reached, or the migrations have not been applied, the whole run fails
// before any test starts. The error names the database, never a password.

export default async function requireTestDatabase(): Promise<void> {
  const client = new pg.Client({
    connectionString: testDatabaseUrl('owner'),
    connectionTimeoutMillis: 5_000,
  });
  try {
    await client.connect();
    const { rows } = await client.query<{ applied: number }>(
      `SELECT count(*)::int AS applied FROM public._prisma_migrations WHERE finished_at IS NOT NULL`,
    );
    if (!rows[0]?.applied) throw new Error('no migrations applied');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `pnpm test:db needs machinecare_test with the migrations applied (${reason}). ` +
        'Start it with `docker compose up -d --wait postgres` and run `pnpm --filter @machinecare/api migrate:deploy:test`.',
      { cause: error },
    );
  } finally {
    await client.end().catch(() => undefined);
  }
}

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { snapshot } from './testing/snapshot.js';
import { testPools, testShadowDatabaseUrl } from './testing/test-databases.js';

// D-063: (1) any "no privileges were granted" or "no privileges could be revoked" warning
// during a migration is a failure; (2) a replay of every migration on the reused shadow
// database gives exactly the same owners, policies, grants and functions as the first
// install in the test database. Each replay runs in one transaction that is rolled back,
// so the shadow database is never cleaned between Prisma runs by this test.

const migrationsDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../prisma/migrations',
);
const migrationFiles = readdirSync(migrationsDir, { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort()
  .map((name) => ({
    name,
    sql: readFileSync(resolve(migrationsDir, name, 'migration.sql'), 'utf8'),
  }));

/** Frozen on 17-Dec-2026 (D-062): never edited again; schema changes are new migrations. */
const M1_MIGRATION = '20261216120000_m1_platform';
const M1_MIGRATION_SHA256 = '934304457049a70e6a31de64cc1e668024edd6e7a47b636e19f86200a290469a';

const PRIVILEGE_WARNING = /no privileges (were granted|could be revoked)/i;
const db = testPools();

afterAll(async () => {
  await Promise.all(Object.values(db).map((p) => p.end()));
});

interface Replay {
  warnings: string[];
  privilegeWarnings: string[];
  snapshot: unknown;
}

/** Runs SQL as mc_owner in the shadow database inside a rolled-back transaction, collecting warnings. */
async function inShadow<T>(fn: (client: pg.Client, warnings: string[]) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: testShadowDatabaseUrl() });
  const warnings: string[] = [];
  client.on('notice', (notice) => {
    if (notice.severity === 'WARNING') warnings.push(notice.message ?? '');
  });
  await client.connect();
  try {
    await client.query('BEGIN');
    return await fn(client, warnings);
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
}

async function replayAllMigrations(): Promise<Replay> {
  return inShadow(async (client, warnings) => {
    // Remove what Prisma's cleanup left; database-level defaults deliberately stay.
    await client.query('DROP SCHEMA IF EXISTS app CASCADE');
    for (const migration of migrationFiles) {
      await client.query(migration.sql);
    }
    return {
      warnings,
      privilegeWarnings: warnings.filter((w) => PRIVILEGE_WARNING.test(w)),
      snapshot: await snapshot(client),
    };
  });
}

describe('migration warnings and repeatability (D-063)', { timeout: 120_000 }, () => {
  it('the M1 migration is frozen: unchanged, first, and every later change is a new migration (D-062)', () => {
    const [first, ...later] = migrationFiles;
    expect(first?.name).toBe(M1_MIGRATION);
    // Line endings normalised, so a Windows checkout (CRLF) hashes the same as Linux.
    const hash = createHash('sha256')
      .update((first?.sql ?? '').replace(/\r\n/g, '\n'))
      .digest('hex');
    expect(hash).toBe(M1_MIGRATION_SHA256);
    for (const migration of later) expect(migration.name > M1_MIGRATION).toBe(true);
  });

  it('the warning check catches a "no privileges were granted" warning', async () => {
    const warnings = await inShadow(async (client, collected) => {
      // mc_owner can read pg_class only through PUBLIC, without grant option.
      await client.query('GRANT SELECT ON pg_catalog.pg_class TO mc_app');
      return collected;
    });
    expect(warnings.some((w) => PRIVILEGE_WARNING.test(w))).toBe(true);
  });

  it('replaying every migration twice on the reused shadow database gives no warnings at all', async () => {
    for (const run of [1, 2]) {
      const replay = await replayAllMigrations();
      expect({ run, privilegeWarnings: replay.privilegeWarnings }).toEqual({
        run,
        privilegeWarnings: [],
      });
      expect({ run, warnings: replay.warnings }).toEqual({ run, warnings: [] });
    }
  });

  it('a repeated shadow replay matches the first install exactly', async () => {
    const firstInstall = await snapshot(db.owner);
    const first = await replayAllMigrations();
    const second = await replayAllMigrations();
    expect(first.snapshot).toEqual(firstInstall);
    expect(second.snapshot).toEqual(firstInstall);
  });
});

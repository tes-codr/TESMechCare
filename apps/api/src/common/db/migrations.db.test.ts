import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import { snapshot as takeSnapshot } from './testing/snapshot.js';
import { testDatabaseUrl, testPools, testShadowDatabaseUrl } from './testing/test-databases.js';

// Prisma must never remove or overwrite database rules it cannot represent (D-056, D-060).
// The snapshot covers owners, policies, RLS flags, table, column, schema and default
// privileges, functions, triggers, constraints and indexes. It must be identical before and
// after `migrate deploy` and a no-op `migrate dev --create-only`, and `migrate diff` must be
// empty. The no-op run works on a temporary copy of the migrations folder, never the repo's
// (D-063): with no changes, Prisma 7 still writes an empty migration for hand-written SQL.

const apiRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const migrationsDir = resolve(apiRoot, 'prisma/migrations');
const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
const EMPTY_MIGRATION = '-- This is an empty migration.';
const db = testPools();

afterAll(async () => {
  await Promise.all(Object.values(db).map((p) => p.end()));
});

function prisma(extraEnv: Record<string, string>, ...args: string[]): string {
  return execFileSync(process.execPath, [prismaCli, ...args], {
    cwd: apiRoot,
    encoding: 'utf8',
    env: {
      ...process.env,
      DATABASE_OWNER_URL: testDatabaseUrl('owner'),
      SHADOW_DATABASE_URL: testShadowDatabaseUrl(),
      PRISMA_HIDE_UPDATE_MESSAGE: '1',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

const snapshot = (): Promise<unknown> => takeSnapshot(db.owner);

async function appliedMigrations(): Promise<string[]> {
  const { rows } = await db.owner.query<{ migration_name: string }>(
    'SELECT migration_name FROM public._prisma_migrations ORDER BY migration_name',
  );
  return rows.map((r) => r.migration_name);
}

describe('Prisma Migrate keeps every database rule', { timeout: 180_000 }, () => {
  it('snapshot covers the M1 rules (sanity check)', async () => {
    const snap = (await snapshot()) as Record<string, unknown[] | null>;
    expect(snap['policies']?.length).toBeGreaterThan(30);
    expect(snap['functions']?.length).toBeGreaterThan(4);
    expect(snap['constraints']?.length).toBeGreaterThan(50);
  });

  it('M1-10: the platform_first_admin policies are gone; mc_lookup has the first-admin policies', async () => {
    const snap = (await snapshot()) as Record<string, { tablename: string; policyname: string }[]>;
    const names = (snap['policies'] ?? []).map((p) => `${p.tablename}.${p.policyname}`);
    expect(names.filter((n) => n.endsWith('.platform_first_admin'))).toEqual([]);
    expect(names.filter((n) => n.includes('lookup_first_admin')).sort()).toEqual([
      'invitations.lookup_first_admin_cancel',
      'invitations.lookup_first_admin_insert',
      'membership_roles.lookup_first_admin_insert',
      'membership_roles.lookup_first_admin_read',
      'memberships.lookup_first_admin_insert',
      'memberships.lookup_first_admin_update',
    ]);
  });

  it('`migrate deploy` with nothing pending changes nothing', async () => {
    const before = await snapshot();
    const output = prisma({}, 'migrate', 'deploy');
    expect(output).toContain('No pending migrations to apply');
    expect(await snapshot()).toEqual(before);
  });

  // Each command reuses the shadow database, so three runs in a row prove nothing is left
  // behind there that breaks the next run (D-062, D-063).
  for (const run of [1, 2, 3]) {
    it(`\`migrate diff\` between the migrations and schema.prisma is empty (run ${run})`, () => {
      // --exit-code makes the command fail (exit 2) when there is any difference.
      const output = prisma(
        {},
        'migrate',
        'diff',
        '--from-migrations',
        'prisma/migrations',
        '--to-schema',
        'prisma/schema.prisma',
        '--script',
        '--exit-code',
      );
      expect(output).toContain('This is an empty migration');
    });

    it(`a no-op \`migrate dev --create-only\` on a temporary copy writes only an empty migration and changes nothing (run ${run})`, async () => {
      const repoBefore = readdirSync(migrationsDir).sort();
      const appliedBefore = await appliedMigrations();
      const snapshotBefore = await snapshot();
      const copy = mkdtempSync(join(tmpdir(), 'machinecare-migrations-'));
      try {
        cpSync(migrationsDir, copy, { recursive: true });
        prisma(
          { PRISMA_MIGRATIONS_DIR: copy },
          'migrate',
          'dev',
          '--create-only',
          '--name',
          'noop_check',
        );

        const created = readdirSync(copy).filter((name) => !repoBefore.includes(name));
        expect(created).toHaveLength(1);
        const [folder] = created;
        expect(folder).toMatch(/^\d{14}_noop_check$/);
        const sql = readFileSync(join(copy, folder ?? '', 'migration.sql'), 'utf8');
        expect(sql.trim()).toBe(EMPTY_MIGRATION);

        expect(readdirSync(migrationsDir).sort()).toEqual(repoBefore);
        expect(await appliedMigrations()).toEqual(appliedBefore);
        expect(await snapshot()).toEqual(snapshotBefore);
      } finally {
        rmSync(copy, { recursive: true, force: true });
      }
    });
  }
});

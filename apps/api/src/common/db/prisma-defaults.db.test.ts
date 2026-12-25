import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  insertAuditEntry,
  insertAuthEmail,
  insertMembership,
  insertOperatingHoursParameter,
} from './inserts.js';
import { testPools } from './testing/test-databases.js';

// D-066: Prisma 7 sends every @default it knows itself (only dbgenerated() defaults are left to
// the database). A role that may INSERT into a table but not set one of those columns would
// have every Prisma create() refused. This compares, for each role that writes through Prisma,
// its INSERT grants with the columns Prisma would send. A new table with the same problem
// fails here until it gets its own insert function, lint ban and exception.

const schemaPath = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../../prisma/schema.prisma',
);
const db = testPools();

afterAll(async () => {
  await Promise.all(Object.values(db).map((p) => p.end()));
});

/** Roles that write through Prisma. mc_owner (migrations) and mc_lookup (SQL functions) do not. */
const PRISMA_ROLES = ['mc_app', 'mc_auth', 'mc_platform'] as const;

/**
 * Accepted exceptions: table and column where Prisma would send a column these roles may not
 * set. Each is safe only because rows are inserted through the named db-layer function and
 * ESLint blocks Prisma create/upsert on the model (D-066). Anything else is a violation.
 */
const EXCEPTIONS: { table: string; column: string; roles: string[]; handledBy: string }[] = [
  { table: 'memberships', column: 'status', roles: ['mc_app'], handledBy: insertMembership.name },
  {
    table: 'audit_log',
    column: 'at',
    roles: ['mc_app', 'mc_auth', 'mc_platform'],
    handledBy: insertAuditEntry.name,
  },
  // D-069: a queued email always starts unsent, due now, with no attempts.
  ...['created_at', 'attempts', 'next_attempt_at'].map((column) => ({
    table: 'auth_email_outbox',
    column,
    roles: ['mc_app', 'mc_auth', 'mc_platform'],
    handledBy: insertAuthEmail.name,
  })),
  // M2 (D-077): mc_platform inserts only the operating-hours parameter of a new tenant.
  ...['active', 'created_at', 'updated_at', 'version'].map((column) => ({
    table: 'reading_parameters',
    column,
    roles: ['mc_platform'],
    handledBy: insertOperatingHoursParameter.name,
  })),
];

/** Columns with a Prisma-side @default (not dbgenerated) in each model of schema "app". */
function prismaSentDefaults(): Map<string, string[]> {
  const schema = readFileSync(schemaPath, 'utf8');
  const result = new Map<string, string[]>();
  for (const [, model, body] of schema.matchAll(/^model (\w+) \{\n([\s\S]*?)^\}/gm)) {
    if (!model || !body || !/@@schema\("app"\)/.test(body)) continue;
    const table = /@@map\("([^"]+)"\)/.exec(body)?.[1] ?? model;
    const columns = body
      .split('\n')
      .map((line) => line.trim())
      .filter(
        (line) =>
          /^\w+\s/.test(line) && /@default\(/.test(line) && !/@default\(dbgenerated/.test(line),
      )
      .map((line) => /@map\("([^"]+)"\)/.exec(line)?.[1] ?? line.split(/\s+/)[0] ?? '');
    if (columns.length > 0) result.set(table, columns);
  }
  return result;
}

describe('Prisma defaults against INSERT grants (D-066)', () => {
  it('the schema parser finds the expected models', () => {
    const sent = prismaSentDefaults();
    expect(sent.has('memberships')).toBe(true);
    expect(sent.has('tenants')).toBe(true);
  });

  it('every exception is handled by a db-layer insert function', () => {
    expect([...new Set(EXCEPTIONS.map((e) => e.handledBy))]).toEqual([
      'insertMembership',
      'insertAuditEntry',
      'insertAuthEmail',
      'insertOperatingHoursParameter',
    ]);
  });

  it('no Prisma-writing role is sent a default column it cannot insert', async () => {
    const violations: string[] = [];
    const excepted: string[] = [];
    for (const [table, columns] of prismaSentDefaults()) {
      for (const role of PRISMA_ROLES) {
        const { rows } = await db.owner.query<{ writes: boolean }>(
          `SELECT has_any_column_privilege($1, $2, 'INSERT') AS writes`,
          [role, `app.${table}`],
        );
        if (!rows[0]?.writes) continue;
        for (const column of columns) {
          const { rows: col } = await db.owner.query<{ allowed: boolean }>(
            `SELECT has_column_privilege($1, $2, $3, 'INSERT') AS allowed`,
            [role, `app.${table}`, column],
          );
          if (col[0]?.allowed) continue;
          const found = `${role} → ${table}.${column}`;
          const isException = EXCEPTIONS.some(
            (e) => e.table === table && e.column === column && e.roles.includes(role),
          );
          (isException ? excepted : violations).push(found);
        }
      }
    }
    expect(violations).toEqual([]);
    // Every exception is still needed: one that no longer matches must be removed, not kept.
    expect(excepted.sort()).toEqual(
      EXCEPTIONS.flatMap((e) => e.roles.map((r) => `${r} → ${e.table}.${e.column}`)).sort(),
    );
  });
});

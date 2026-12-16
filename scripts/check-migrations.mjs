// Fails when a migrations folder contains an empty migration or a test leftover (D-063).
// Usage: node scripts/check-migrations.mjs [migrations-dir ...]
// Without arguments it checks apps/api/prisma/migrations.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const dirs = process.argv.length > 2 ? process.argv.slice(2) : ['apps/api/prisma/migrations'];

/** SQL with comments and whitespace removed; empty means the migration does nothing. */
function meaningfulSql(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--[^\n]*/g, '')
    .trim();
}

const problems = [];
for (const dir of dirs) {
  const root = resolve(dir);
  if (!existsSync(root)) {
    problems.push(`${dir}: folder not found`);
    continue;
  }
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const name = join(dir, entry.name);
    if (entry.name.includes('noop_check')) {
      problems.push(`${name}: test leftover ("noop_check" in the name)`);
    }
    const file = join(root, entry.name, 'migration.sql');
    if (!existsSync(file)) {
      problems.push(`${name}: no migration.sql`);
    } else if (meaningfulSql(readFileSync(file, 'utf8')) === '') {
      problems.push(`${name}: empty migration`);
    }
  }
}

if (problems.length > 0) {
  console.error(`Migration check failed:\n${problems.map((p) => `  - ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`Migration check passed: ${dirs.join(', ')}`);

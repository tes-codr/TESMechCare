import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ROLES } from './permissions.js';

// M1-11 done-when (D-068): code checks permissions, never role names. This scans the API
// source for comparisons with a role name in TypeScript (`=== 'engineer'`,
// `.includes('tenant_admin')`, `case 'distributor_admin':`). SQL text is not scanned: the
// last-admin rule counts tenant_admin rows on purpose, which is data, not a permission check.

const SRC = join(import.meta.dirname, '../..');
/** Files allowed to name roles, each with its reason. */
const ALLOWED: Record<string, string> = {
  'common/access/permissions.ts': 'the role-to-permission map itself',
  'common/auth/user-access.ts':
    'admin session limits and MFA rules apply to tenant admins (architecture 8.1)',
};

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'generated' ? [] : files(path);
    return /\.ts$/.test(name) &&
      !/\.test\.ts$/.test(name) &&
      !path.includes('testing') &&
      !path.includes('seed')
      ? [path]
      : [];
  });
}

describe('D-068: permission checks never use role names', () => {
  it('no TypeScript comparison with a role name outside the permission map', () => {
    const role = ROLES.join('|');
    const comparison = new RegExp(
      `(===|!==|==|!=)\\s*'(${role})'|'(${role})'\\s*(===|!==)|\\.includes\\(\\s*'(${role})'\\s*\\)|case\\s+'(${role})'`,
    );
    const found = files(SRC)
      .map((path) => relative(SRC, path).replaceAll('\\', '/'))
      .filter((path) => !Object.hasOwn(ALLOWED, path))
      .flatMap((path) =>
        readFileSync(join(SRC, path), 'utf8')
          .split('\n')
          .map((line, i) => ({ path, line: i + 1, text: line }))
          .filter((l) => comparison.test(l.text) && !/^\s*(\/\/|\*)/.test(l.text)),
      );
    expect(found).toEqual([]);
  });

  it('finds such a comparison', () => {
    const comparison = new RegExp(`\\.includes\\(\\s*'(${ROLES.join('|')})'\\s*\\)`);
    expect(comparison.test(`if (roles.includes('tenant_admin')) allow();`)).toBe(true);
  });
});

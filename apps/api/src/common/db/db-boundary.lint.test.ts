import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// The base Prisma clients and the drivers may only be imported inside src/common/db (OD-18).

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const eslint = new ESLint({ cwd: repoRoot });

async function ruleErrors(rule: string, code: string, file: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: resolve(repoRoot, file) });
  return (result?.messages ?? []).filter((m) => m.ruleId === rule).map((m) => m.message);
}

const restrictedImportErrors = (code: string, file: string) =>
  ruleErrors('no-restricted-imports', code, file);

describe('database boundary lint rule', () => {
  const outside = 'apps/api/src/modules/platform/probe.ts';

  it.each([
    `import { PrismaClient } from '../../generated/prisma/client.js';`,
    `import { Prisma } from '@prisma/client';`,
    `import { PrismaPg } from '@prisma/adapter-pg';`,
    `import pg from 'pg';`,
  ])('fails outside src/common/db: %s', async (code) => {
    expect(await restrictedImportErrors(`${code}\nexport {};\n`, outside)).toHaveLength(1);
  });

  it('allows the same imports inside src/common/db', async () => {
    const code = `import { PrismaPg } from '@prisma/adapter-pg';\nexport const x = PrismaPg;\n`;
    expect(await restrictedImportErrors(code, 'apps/api/src/common/db/probe.ts')).toEqual([]);
  });

  it('allows the db layer’s own exports outside src/common/db', async () => {
    const code = `import { withTenant } from '../../common/db/transactions.js';\nexport const x = withTenant;\n`;
    expect(await restrictedImportErrors(code, outside)).toEqual([]);
  });
});

// D-066: memberships and audit_log rows are inserted only with insertMembership() and
// insertAuditEntry(), because Prisma would send columns no application role may set.
describe('Prisma insert ban on memberships and audit_log', () => {
  const outside = 'apps/api/src/modules/platform/probe.ts';
  const banned = (code: string, file = outside) =>
    ruleErrors('no-restricted-syntax', `declare const tx: any;\n${code}\nexport {};\n`, file);

  it.each([
    'tx.memberships.create({ data: {} });',
    'tx.memberships.createMany({ data: [] });',
    'tx.memberships.createManyAndReturn({ data: [] });',
    'tx.memberships.upsert({ where: {}, create: {}, update: {} });',
    'tx.audit_log.create({ data: {} });',
    'tx.audit_log.createMany({ data: [] });',
    'tx.audit_log.createManyAndReturn({ data: [] });',
    'tx.audit_log.upsert({ where: {}, create: {}, update: {} });',
    "tx['memberships']['create']({ data: {} });",
    "tx.audit_log['createMany']({ data: [] });",
    "tx['memberships'].upsert({ where: {}, create: {}, update: {} });",
    'const create = tx.audit_log.create;',
  ])('fails outside src/common/db: %s', async (code) => {
    expect(await banned(code)).toHaveLength(1);
  });

  it.each([
    'tx.memberships.findMany({});',
    'tx.memberships.update({ where: {}, data: {} });',
    'tx.audit_log.findMany({});',
    'tx.tenants.create({ data: {} });',
    'tx.membership_roles.create({ data: {} });',
  ])('allows other calls outside src/common/db: %s', async (code) => {
    expect(await banned(code)).toEqual([]);
  });

  it('allows the calls inside src/common/db', async () => {
    expect(
      await banned('tx.audit_log.create({ data: {} });', 'apps/api/src/common/db/probe.ts'),
    ).toEqual([]);
  });
});

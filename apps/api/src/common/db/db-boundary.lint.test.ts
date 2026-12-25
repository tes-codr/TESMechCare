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

// M1-3: tests are never skipped or focused, so a skipped security or database test cannot pass CI.
describe('test skip ban', () => {
  const skipErrors = (code: string, file: string) =>
    ruleErrors(
      'no-restricted-syntax',
      `declare const it: any, describe: any, ctx: any;\n${code}\nexport {};\n`,
      file,
    );

  it.each([
    "it.skip('x', () => {});",
    "it.only('x', () => {});",
    "it.todo('x');",
    "describe.skip('x', () => {});",
    "it.skipIf(true)('x', () => {});",
    "describe.runIf(false)('x', () => {});",
    'ctx.skip();',
  ])('fails in test files: %s', async (code) => {
    for (const file of [
      'apps/api/src/common/db/probe.db.test.ts',
      'apps/api/src/modules/platform/probe.test.ts',
      'apps/web/src/probe.test.tsx',
    ]) {
      expect(await skipErrors(code, file)).toHaveLength(1);
    }
  });

  it('allows ordinary tests', async () => {
    expect(
      await skipErrors(
        "describe('x', () => { it('y', () => {}); });",
        'apps/api/src/common/db/probe.db.test.ts',
      ),
    ).toEqual([]);
  });
});

// D-021: web screens use Mantine through the shared components; directly only for layout.
describe('web Mantine boundary (D-021)', () => {
  const screen = 'apps/web/src/areas/staff/probe.tsx';
  const mantineErrors = (code: string, file = screen) =>
    restrictedImportErrors(`${code}\nexport const x = 1;\n`, file);

  it.each([
    "import { Button } from '@mantine/core';",
    "import { TextInput, Stack } from '@mantine/core';",
    "import { Badge as B } from '@mantine/core';",
  ])('fails in a screen: %s', async (code) => {
    expect(await mantineErrors(code)).toHaveLength(1);
  });

  it('allows layout primitives in a screen', async () => {
    expect(await mantineErrors("import { Stack, Group, Grid } from '@mantine/core';")).toEqual([]);
  });

  it('allows any Mantine import inside the shared components', async () => {
    expect(
      await mantineErrors(
        "import { Button } from '@mantine/core';",
        'apps/web/src/components/Probe.tsx',
      ),
    ).toEqual([]);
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
    'tx.auth_email_outbox.create({ data: {} });',
    'tx.auth_email_outbox.createMany({ data: [] });',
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

  it('still applies in test files outside src/common/db', async () => {
    expect(
      await banned(
        'tx.memberships.create({ data: {} });',
        'apps/api/src/modules/platform/probe.test.ts',
      ),
    ).toHaveLength(1);
  });

  it('allows the calls inside src/common/db', async () => {
    expect(
      await banned('tx.audit_log.create({ data: {} });', 'apps/api/src/common/db/probe.ts'),
    ).toEqual([]);
  });
});

// M2-1: schemas and lists from @machinecare/shared are never defined a second time in the apps.
describe('shared schema copy ban', () => {
  const copyErrors = (code: string, file: string) => ruleErrors('no-restricted-syntax', code, file);
  const copy = `declare const z: any;
export const newPersonSchema = z.object({});
`;

  it.each([
    'apps/api/src/modules/platform/probe.ts',
    'apps/api/src/modules/platform/probe.test.ts',
    'apps/web/src/people/Probe.tsx',
    'apps/web/src/people/Probe.test.tsx',
  ])('fails in %s', async (file) => {
    expect(await copyErrors(copy, file)).toHaveLength(1);
  });

  it('allows the definition in packages/shared and an import in the apps', async () => {
    expect(await copyErrors(copy, 'packages/shared/src/probe.ts')).toEqual([]);
    const use = `import { newPersonSchema } from '@machinecare/shared';
export const x = newPersonSchema;
`;
    expect(await copyErrors(use, 'apps/web/src/people/Probe.tsx')).toEqual([]);
  });
});

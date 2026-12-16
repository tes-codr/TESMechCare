import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

// The base Prisma clients and the drivers may only be imported inside src/common/db (OD-18).

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');
const eslint = new ESLint({ cwd: repoRoot });

async function restrictedImportErrors(code: string, file: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: resolve(repoRoot, file) });
  return (result?.messages ?? [])
    .filter((m) => m.ruleId === 'no-restricted-imports')
    .map((m) => m.message);
}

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

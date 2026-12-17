import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/coverage/**',
      '**/node_modules/**',
      '**/*.config.*',
      'apps/api/src/generated/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    languageOptions: {
      globals: { ...globals.node },
    },
    rules: {
      '@typescript-eslint/consistent-type-imports': 'error',
    },
  },
  {
    // Nest resolves constructor parameters from emitted type metadata, so these imports
    // must stay value imports.
    files: ['apps/api/**/*.ts'],
    rules: {
      '@typescript-eslint/consistent-type-imports': 'off',
      '@typescript-eslint/no-extraneous-class': ['error', { allowWithDecorator: true }],
    },
  },
  {
    // Only the db layer may create database clients (OD-18). Everything else goes through
    // withTenant() and withSignIn() in src/common/db.
    files: ['apps/api/src/**/*.ts'],
    ignores: ['apps/api/src/common/db/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['**/generated/prisma', '**/generated/prisma/*'],
              message: 'Use the db layer in src/common/db (OD-18).',
            },
            {
              group: ['@prisma/client', '@prisma/client/*', '@prisma/adapter-pg', 'pg'],
              message: 'Database drivers are only used in src/common/db (OD-18).',
            },
          ],
        },
      ],
      // Prisma sends schema defaults itself, including memberships.status and audit_log.at,
      // which no application role may set (D-066). Use insertMembership() and
      // insertAuditEntry() from src/common/db/inserts.ts.
      'no-restricted-syntax': [
        'error',
        // .name matches tx.memberships.create, .value matches tx['memberships']['create'].
        ...['name', 'value'].flatMap((method) =>
          ['name', 'value'].map((model) => ({
            selector: `MemberExpression[property.${method}=/^(create|createMany|createManyAndReturn|upsert)$/][object.property.${model}=/^(memberships|audit_log)$/]`,
            message:
              'Insert memberships and audit_log rows with insertMembership() or insertAuditEntry() from src/common/db (D-066).',
          })),
        ),
      ],
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
    },
  },
);

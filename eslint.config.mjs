import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Prisma sends schema defaults itself, including memberships.status, audit_log.at and the
// auth_email_outbox delivery columns, which no inserting role may set (D-066, D-069). Use
// insertMembership() and insertAuditEntry() from src/common/db/inserts.ts, and queueAuthEmail()
// from src/common/auth-email. .name matches tx.memberships.create, .value tx['memberships'].
const prismaInsertBan = ['name', 'value'].flatMap((method) =>
  ['name', 'value'].map((model) => ({
    selector: `MemberExpression[property.${method}=/^(create|createMany|createManyAndReturn|upsert)$/][object.property.${model}=/^(memberships|audit_log|auth_email_outbox|reading_parameters)$/]`,
    message:
      'Insert memberships, audit_log, auth_email_outbox and reading_parameters rows with insertMembership(), insertAuditEntry(), queueAuthEmail() or raw SQL such as insertOperatingHoursParameter() (D-066, D-069, D-077).',
  })),
);

// Tests are never skipped or focused (M1-3): a skipped security or database test would pass CI.
const testSkipBan = [
  {
    selector: 'MemberExpression[property.name=/^(skip|only|todo|skipIf|runIf)$/]',
    message: 'Tests are never skipped or focused (M1-3). Fix or remove the test instead.',
  },
];

// The Zod schemas and fixed lists that live in packages/shared (M2-1): the apps import them from
// @machinecare/shared and never define a second copy under the same name.
const SHARED_NAMES = [
  'tenantSettingsSchema',
  'tenantSettingsPatchSchema',
  'platformSettingsSchema',
  'platformSettingsPatchSchema',
  'profileFields',
  'profilePatchSchema',
  'firstAdminSchema',
  'createTenantSchema',
  'statusChangeSchema',
  'moduleChangeSchema',
  'settingsPatchSchema',
  'contactPhone',
  'reasonSchema',
  'newPersonSchema',
  'personPatchSchema',
  'rolesSchema',
  'peopleQuerySchema',
  'PERSON_STATES',
  'distributorSchema',
  'newDistributorSchema',
  'distributorPatchSchema',
  'newTeamSchema',
  'teamPatchSchema',
  'teamMembersSchema',
  'newOrgUnitSchema',
  'orgUnitPatchSchema',
  'ORG_UNIT_TYPES',
  'auditQuerySchema',
  'tenantAuditReadSchema',
  'STAFF_ROLES',
  'DISTRIBUTOR_ROLES',
  'ROLES',
  'V1_MODULES',
  'DATE_FORMATS',
  'newManufacturerSchema',
  'manufacturerPatchSchema',
  'newModelSchema',
  'modelPatchSchema',
  'newComponentSchema',
  'componentPatchSchema',
  'newReadingParameterSchema',
  'readingParameterPatchSchema',
  'modelsQuerySchema',
  'READING_CODE',
  'gstin',
  'addressSchema',
  'communicationPrefsSchema',
  'newSiteSchema',
  'sitePatchSchema',
  'newContactSchema',
  'contactPatchSchema',
  'newCustomerSchema',
  'customerPatchSchema',
  'RELATIONSHIP_KINDS',
  'newRelationshipSchema',
  'externalIdSchema',
  'customersQuerySchema',
  'UPLOAD_TYPES',
  'newUploadSchema',
  'ATTACHMENT_CATEGORIES',
  'newAttachmentSchema',
  'attachmentPatchSchema',
  'serialNumber',
  'APPROVAL_STATUSES',
  'LIFECYCLE_STATUSES',
  'CONNECTIVITY_MODES',
  'MACHINE_STATUS_FILTERS',
  'configurationEntrySchema',
  'newMachineComponentSchema',
  'machineComponentPatchSchema',
  'newMachineSchema',
  'machinePatchSchema',
  'configurationPutSchema',
  'approvalSchema',
  'rejectionSchema',
  'machinesQuerySchema',
  'transferSchema',
  'operatorChangeSchema',
  'payingCustomerSchema',
  'distributorChangeSchema',
  'replaceSchema',
  'retireSchema',
  'cancelChangeSchema',
  'OWNERSHIP_CHANGE_STATUSES',
  'ownershipChangesQuerySchema',
  'tenantsQuerySchema',
  'readingValue',
  'newReadingSchema',
  'READING_STATUSES',
  'readingReviewSchema',
  'readingsQuerySchema',
  'readingsToReviewQuerySchema',
  'timelineQuerySchema',
  'qrIssueSchema',
  'qrRemoveSchema',
  'qrLabelsSchema',
  'IMPORT_KINDS',
  'CUSTOMER_COLUMNS',
  'MACHINE_COLUMNS',
  'IMPORT_ERROR_CODES',
  'startImportSchema',
  'commitImportSchema',
  'CUSTOMER_ROLES',
  'customerPersonSchema',
  'customerPersonPatchSchema',
];
const sharedCopyBan = [
  {
    selector: `VariableDeclarator[id.name=/^(${SHARED_NAMES.join('|')})$/]`,
    message: 'Import this from @machinecare/shared; never define a second copy (M2-1).',
  },
];

// In flat config a later no-restricted-syntax replaces an earlier one, so files that need both
// bans get both lists in one block (the last block below).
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
            {
              group: ['@aws-sdk/*'],
              message: 'Use ObjectStorage in src/common/storage, the only storage service (M2-5).',
            },
          ],
        },
      ],
      'no-restricted-syntax': ['error', ...prismaInsertBan, ...sharedCopyBan],
    },
  },
  {
    // The storage service is the one place that uses the AWS SDK (M2-5); the database bans stay.
    files: ['apps/api/src/common/storage/**/*.ts'],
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
    },
  },
  {
    files: ['**/*.test.{ts,tsx}', '**/*.spec.ts'],
    rules: { 'no-restricted-syntax': ['error', ...testSkipBan] },
  },
  {
    files: ['apps/api/src/**/*.test.ts'],
    ignores: ['apps/api/src/common/db/**'],
    rules: {
      'no-restricted-syntax': ['error', ...prismaInsertBan, ...testSkipBan, ...sharedCopyBan],
    },
  },
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: {
      globals: { ...globals.browser },
    },
    rules: { 'no-restricted-syntax': ['error', ...sharedCopyBan] },
  },
  {
    files: ['apps/web/**/*.test.{ts,tsx}', 'apps/web/**/*.spec.ts'],
    rules: { 'no-restricted-syntax': ['error', ...testSkipBan, ...sharedCopyBan] },
  },
  {
    // Screens use Mantine only through the shared components, and directly only for layout
    // (D-021, architecture 10). The components folder itself wraps Mantine.
    files: ['apps/web/src/**/*.{ts,tsx}'],
    ignores: ['apps/web/src/components/**'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            {
              name: '@mantine/core',
              allowImportNames: [
                'Box',
                'Center',
                'Container',
                'Divider',
                'Flex',
                'Grid',
                'Group',
                'SimpleGrid',
                'Space',
                'Stack',
              ],
              message:
                'Use the shared components in src/components; Mantine directly only for layout (D-021).',
            },
          ],
        },
      ],
    },
  },
);

import { requireEnv } from '../../env.js';
import { createDbClient } from '../prisma.js';
import { SEED_TES_ADMIN, SEED_USERS, seedLocal } from './local-seed.js';
import { assertStagingOnly } from './staging-guard.js';

// `node dist/common/db/seed/run-staging-demo.js` inside the api container on staging (M2-13,
// T5): the demo tenants and people (the same made-up ones as the local seed), so the M2 journeys
// can run against staging. Refuses unless APP_ENV=staging; takes no arguments. Connections come
// from the deployed DATABASE_*_URL variables (DATABASE_OWNER_URL for this command only), the
// demo passwords from STAGING_DEMO_PASSWORD and STAGING_DEMO_TES_ADMIN_PASSWORD (secrets files).
// Prints counts and email addresses only, never a password.

assertStagingOnly(process.env, process.argv.slice(2));
const clients = {
  owner: createDbClient({ connectionString: requireEnv('DATABASE_OWNER_URL'), maxConnections: 1 }),
  app: createDbClient({ connectionString: requireEnv('DATABASE_URL'), maxConnections: 1 }),
  auth: createDbClient({ connectionString: requireEnv('DATABASE_AUTH_URL'), maxConnections: 1 }),
  platform: createDbClient({
    connectionString: requireEnv('DATABASE_PLATFORM_URL'),
    maxConnections: 1,
  }),
};
try {
  const summary = await seedLocal(clients, {
    user: requireEnv('STAGING_DEMO_PASSWORD'),
    tesAdmin: requireEnv('STAGING_DEMO_TES_ADMIN_PASSWORD'),
  });
  console.log(`Staging demo data: ${JSON.stringify(summary)}`);
  console.log(
    `Demo sign-in: ${SEED_USERS.map((u) => u.email).join(', ')} and ${SEED_TES_ADMIN.email}.`,
  );
} finally {
  await Promise.all(Object.values(clients).map((c) => c.$disconnect()));
}

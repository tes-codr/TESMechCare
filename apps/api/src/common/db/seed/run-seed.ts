import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { SEED_TES_ADMIN, SEED_USERS, seedLocal } from './local-seed.js';
import { createSeedClients, seedPasswords } from './seed-clients.js';

// `pnpm --filter @machinecare/api seed [machinecare_test]` (M1-5 e). Seeds the local
// development database (default) or the local test database. Prints counts and email
// addresses only, never a password; the passwords are SEED_USER_PASSWORD and
// SEED_TES_ADMIN_PASSWORD in .env.

const envFile = resolve(process.cwd(), '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const database = process.argv[2] ?? 'machinecare';
const clients = createSeedClients(database);
try {
  const summary = await seedLocal(clients, seedPasswords());
  console.log(`Seeded ${database}: ${JSON.stringify(summary)}`);
  console.log(
    `Sign in locally with ${SEED_USERS.map((u) => u.email).join(', ')} (password SEED_USER_PASSWORD) ` +
      `or ${SEED_TES_ADMIN.email} (password SEED_TES_ADMIN_PASSWORD; MFA set-up from M1-7).`,
  );
} finally {
  await Promise.all(Object.values(clients).map((c) => c.$disconnect()));
}

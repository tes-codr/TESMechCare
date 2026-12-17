import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { insertMembership } from '../inserts.js';
import { assertTestDatabaseUrl } from '../test-database-guard.js';
import { withTenant } from '../transactions.js';
import { SEED_TENANTS } from './local-seed.js';
import { createSeedClients, seedUrls } from './seed-clients.js';

// Test tooling for the Playwright journeys (M1-8): registers a person as an invited engineer
// in the first seed tenant of machinecare_test, as an admin would (registration screens come
// with M1-11). Only ever touches machinecare_test. Prints the membership ID as JSON.
// Usage: node dist/common/db/seed/e2e-invitee.js <email>

const envFile = resolve(process.cwd(), '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const email = process.argv[2];
if (!email) throw new Error('Usage: e2e-invitee <email>');
const database = 'machinecare_test';
Object.values(seedUrls(database)).forEach((url) => assertTestDatabaseUrl(url));
const tenant = SEED_TENANTS[0];
if (!tenant) throw new Error('No seed tenant');

const clients = createSeedClients(database);
try {
  const membershipId = await withTenant(clients.app, tenant.id, async (tx) => {
    const id = await insertMembership(tx, {
      tenantId: tenant.id,
      displayName: 'Playwright Invitee',
      contactEmail: email,
      contactPhone: '+919876543210',
      kind: 'staff',
    });
    await tx.$executeRaw`
      INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role)
      VALUES (${tenant.id}::uuid, ${id}::uuid, 'staff', 'engineer')`;
    return id;
  });
  console.log(JSON.stringify({ membershipId }));
} finally {
  await Promise.all(Object.values(clients).map((c) => c.$disconnect()));
}

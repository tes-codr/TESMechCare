import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbClient, type DbClient } from './prisma.js';
import { seedTwoTenants, type TenantFixture } from './testing/seed-helpers.js';
import { testDatabaseUrl, testPools } from './testing/test-databases.js';
import { withSignIn, withTenant } from './transactions.js';

// withTenant() and withSignIn() through real Prisma clients (OD-18, D-043). One connection
// per pool, so every call below reuses the same pooled connection.

const pools = testPools();
const app: DbClient = createDbClient({
  connectionString: testDatabaseUrl('app'),
  maxConnections: 1,
});
const auth: DbClient = createDbClient({
  connectionString: testDatabaseUrl('auth'),
  maxConnections: 1,
});
let f: TenantFixture;

beforeAll(async () => {
  f = await seedTwoTenants(pools);
});

afterAll(async () => {
  await Promise.all([app.$disconnect(), auth.$disconnect()]);
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

describe('withTenant (mc_app)', () => {
  it('sees only the given tenant’s rows', async () => {
    const rows = await withTenant(app, f.tenantA, (tx) =>
      tx.memberships.findMany({ select: { tenant_id: true } }),
    );
    expect(rows.length).toBeGreaterThan(0);
    expect(new Set(rows.map((r) => r.tenant_id))).toEqual(new Set([f.tenantA]));

    const rowsB = await withTenant(app, f.tenantB, (tx) =>
      tx.memberships.findMany({ where: { id: f.membershipA }, select: { id: true } }),
    );
    expect(rowsB).toEqual([]);
  });

  it('leaves nothing behind on the pooled connection afterwards', async () => {
    await withTenant(app, f.tenantA, (tx) => tx.memberships.count());
    expect(await app.memberships.count()).toBe(0);
    expect(await app.tenants.count()).toBe(0);
  });

  it('rolls back the setting with the transaction when the work fails', async () => {
    await expect(
      withTenant(app, f.tenantA, async () => {
        throw new Error('work failed');
      }),
    ).rejects.toThrow('work failed');
    expect(await app.memberships.count()).toBe(0);
  });

  it('refuses a tenant ID that is not a UUID, before touching the database', async () => {
    await expect(withTenant(app, "x' OR true --", (tx) => tx.memberships.count())).rejects.toThrow(
      'tenantId must be a UUID',
    );
  });
});

describe('withSignIn (mc_auth)', () => {
  it('sees only the user’s own active memberships and tenant names', async () => {
    const memberships = await withSignIn(auth, f.userId, (tx) =>
      tx.memberships.findMany({ select: { tenant_id: true, status: true } }),
    );
    expect(memberships).toEqual([{ tenant_id: f.tenantA, status: 'active' }]);

    const tenants = await withSignIn(auth, f.userId, (tx) =>
      tx.tenants.findMany({ select: { id: true, name: true } }),
    );
    expect(tenants).toEqual([{ id: f.tenantA, name: 'Fixture Tenant A' }]);
  });

  it('sees nothing afterwards on the same connection', async () => {
    await withSignIn(auth, f.userId, (tx) => tx.memberships.count());
    expect(await auth.memberships.count()).toBe(0);
  });

  it('refuses a user ID that is not a UUID', async () => {
    await expect(withSignIn(auth, 'not-a-uuid', (tx) => tx.memberships.count())).rejects.toThrow(
      'userId must be a UUID',
    );
  });
});

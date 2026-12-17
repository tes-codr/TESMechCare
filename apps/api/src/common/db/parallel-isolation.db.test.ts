import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertMembership } from './inserts.js';
import { createDbClient, type DbClient } from './prisma.js';
import { withLeakyTenant } from './testing/leaky-tenant.js';
import { seedTwoTenants, type TenantFixture } from './testing/seed-helpers.js';
import { testDatabaseUrl, testPools } from './testing/test-databases.js';
import { withSignIn, withTenant } from './transactions.js';

// M1-4: parallel-request isolation (AC-001 part, BRD 15, BRD 20, D-043). Many concurrent
// mixed requests share a small pool: tenant A work, tenant B work, sign-ins and work with no
// tenant. Each tenant transaction pauses while holding its connection, so requests interleave
// on the same connections. Every request must see only what it is allowed to see.

const POOL_SIZE = 3;
const REQUESTS = 400;
const IN_FLIGHT = 40;
const EXTRA_MEMBERSHIPS = { A: 4, B: 2 }; // on top of the fixture's one per tenant

const pools = testPools();
const app: DbClient = createDbClient({
  connectionString: testDatabaseUrl('app'),
  maxConnections: POOL_SIZE,
});
const auth: DbClient = createDbClient({
  connectionString: testDatabaseUrl('auth'),
  maxConnections: POOL_SIZE,
});
let f: TenantFixture;

// Seeded as mc_app through the db layer, the way tenant code adds members (D-066).
beforeAll(async () => {
  f = await seedTwoTenants(pools);
  for (const [tenantId, extra] of [
    [f.tenantA, EXTRA_MEMBERSHIPS.A],
    [f.tenantB, EXTRA_MEMBERSHIPS.B],
  ] as const) {
    await withTenant(app, tenantId, async (tx) => {
      for (let i = 0; i < extra; i++) {
        await insertMembership(tx, {
          tenantId,
          displayName: `Member ${i}`,
          contactEmail: `member-${randomUUID()}@example.test`,
          kind: 'staff',
        });
      }
    });
  }
});

afterAll(async () => {
  await Promise.all([app.$disconnect(), auth.$disconnect()]);
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

type Kind = 'tenantA' | 'tenantB' | 'signIn' | 'noTenant';
interface Outcome {
  kind: Kind;
  pid: number | null;
  problem: string | null;
}

async function backendPid(tx: { $queryRaw: DbClient['$queryRaw'] }): Promise<number> {
  const rows = await tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
  return rows[0]?.pid ?? -1;
}

/** The tenant client and the function that sets the tenant: withTenant(), or the leak control. */
interface TenantTarget {
  app: DbClient;
  run: typeof withTenant;
}

async function tenantRequest(t: TenantTarget, kind: 'tenantA' | 'tenantB'): Promise<Outcome> {
  const tenantId = kind === 'tenantA' ? f.tenantA : f.tenantB;
  const expected = kind === 'tenantA' ? 1 + EXTRA_MEMBERSHIPS.A : 1 + EXTRA_MEMBERSHIPS.B;
  return t.run(t.app, tenantId, async (tx) => {
    const pid = await backendPid(tx);
    // Hold the connection for up to 5 ms so other requests queue behind and around it.
    await tx.$executeRaw`SELECT pg_sleep(random() * 0.005)`;
    const setting = await tx.$queryRaw<{ value: string }[]>`
      SELECT current_setting('app.tenant_id', true) AS value`;
    const rows = await tx.memberships.findMany({ select: { tenant_id: true } });
    const foreign = rows.filter((r) => r.tenant_id !== tenantId).length;
    const problem =
      setting[0]?.value !== tenantId
        ? 'tenant setting does not match the request'
        : foreign > 0
          ? `${foreign} rows from another tenant`
          : rows.length !== expected
            ? `saw ${rows.length} memberships, expected ${expected}`
            : null;
    return { kind, pid, problem };
  });
}

async function signInRequest(): Promise<Outcome> {
  return withSignIn(auth, f.userId, async (tx) => {
    const pid = await backendPid(tx);
    await tx.$executeRaw`SELECT pg_sleep(random() * 0.005)`;
    const rows = await tx.memberships.findMany({ select: { tenant_id: true, status: true } });
    const ok =
      rows.length === 1 && rows[0]?.tenant_id === f.tenantA && rows[0]?.status === 'active';
    return { kind: 'signIn', pid, problem: ok ? null : `sign-in saw ${rows.length} memberships` };
  });
}

async function noTenantRequest(t: TenantTarget): Promise<Outcome> {
  // Outside withTenant(): whatever pooled connection it gets, it must see nothing.
  const [memberships, tenants] = await Promise.all([
    t.app.memberships.count(),
    t.app.tenants.count(),
  ]);
  const problem =
    memberships + tenants === 0 ? null : `saw ${memberships} memberships, ${tenants} tenants`;
  return { kind: 'noTenant', pid: null, problem };
}

/** Kinds in an even mix, shuffled so neighbouring requests usually differ. */
function plan(): Kind[] {
  const kinds: Kind[] = Array.from(
    { length: REQUESTS },
    (_, i) => (['tenantA', 'tenantB', 'signIn', 'noTenant'] as const)[i % 4] ?? 'noTenant',
  );
  for (let i = kinds.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [kinds[i], kinds[j]] = [kinds[j] ?? 'noTenant', kinds[i] ?? 'noTenant'];
  }
  return kinds;
}

async function runAll(kinds: Kind[], t: TenantTarget): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < kinds.length) {
      const kind = kinds[next++] ?? 'noTenant';
      outcomes.push(
        kind === 'tenantA' || kind === 'tenantB'
          ? await tenantRequest(t, kind)
          : kind === 'signIn'
            ? await signInRequest()
            : await noTenantRequest(t),
      );
    }
  };
  await Promise.all(Array.from({ length: IN_FLIGHT }, worker));
  return outcomes;
}

describe('parallel-request isolation (M1-4)', { timeout: 120_000 }, () => {
  it(`${REQUESTS} mixed concurrent requests on ${POOL_SIZE}-connection pools each see only their own data`, async () => {
    const outcomes = await runAll(plan(), { app, run: withTenant });

    const problems = outcomes
      .filter((o) => o.problem !== null)
      .map((o) => `${o.kind}: ${o.problem}`);
    expect(problems).toEqual([]);

    const count = (kind: Kind) => outcomes.filter((o) => o.kind === kind).length;
    expect({
      total: outcomes.length,
      tenantA: count('tenantA'),
      tenantB: count('tenantB'),
      signIn: count('signIn'),
      noTenant: count('noTenant'),
    }).toEqual({ total: REQUESTS, tenantA: 100, tenantB: 100, signIn: 100, noTenant: 100 });

    // Connections were shared: at most POOL_SIZE backends served 200 tenant transactions,
    // and both tenants ran on the same backends.
    const pidsFor = (kinds: Kind[]) =>
      new Set(outcomes.filter((o) => kinds.includes(o.kind)).map((o) => o.pid));
    const appPids = pidsFor(['tenantA', 'tenantB']);
    const authPids = pidsFor(['signIn']);
    expect(appPids.size).toBeLessThanOrEqual(POOL_SIZE);
    expect(authPids.size).toBeLessThanOrEqual(POOL_SIZE);
    const sharedByBothTenants = [...pidsFor(['tenantA'])].filter((pid) =>
      pidsFor(['tenantB']).has(pid),
    );
    expect(sharedByBothTenants.length).toBeGreaterThan(0);
  });

  it('control: the same checks fail when the tenant is set for the session instead of the transaction', async () => {
    // A separate pool, so the leaked settings never reach the client the real test uses.
    const leakyApp = createDbClient({
      connectionString: testDatabaseUrl('app'),
      maxConnections: POOL_SIZE,
    });
    try {
      const outcomes = await runAll(plan(), { app: leakyApp, run: withLeakyTenant });
      const leaks = outcomes.filter((o) => o.kind === 'noTenant' && o.problem !== null);
      // Requests with no tenant inherit the last tenant set on their connection and see its rows.
      expect(leaks.length).toBeGreaterThan(0);
      expect(leaks[0]?.problem).toMatch(/^saw [1-9]\d* memberships, 1 tenants$/);
    } finally {
      await leakyApp.$disconnect();
    }
  });
});

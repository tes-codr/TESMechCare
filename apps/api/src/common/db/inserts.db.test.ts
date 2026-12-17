import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertAuditEntry, insertMembership } from './inserts.js';
import { createDbClient, type DbClient, type Tx } from './prisma.js';
import { seedTwoTenants, type TenantFixture } from './testing/seed-helpers.js';
import { testDatabaseUrl, testPools } from './testing/test-databases.js';
import { withSignIn, withTenant } from './transactions.js';

// D-066: insertMembership() and insertAuditEntry() leave memberships.status (D-062) and
// audit_log.at (D-064) to the database, work for every role that inserts these rows, and
// commit or roll back with the caller's transaction. Prisma create() stays refused.

const pools = testPools();
const client = (role: 'app' | 'auth' | 'platform'): DbClient =>
  createDbClient({ connectionString: testDatabaseUrl(role), maxConnections: 1 });
const app = client('app');
const auth = client('auth');
const platform = client('platform');
let f: TenantFixture;

beforeAll(async () => {
  f = await seedTwoTenants(pools);
});

afterAll(async () => {
  await Promise.all([app.$disconnect(), auth.$disconnect(), platform.$disconnect()]);
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

/** The transaction's now() in microseconds, to compare with a stored "at" exactly. */
async function txNow(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ us: string }[]>`
    SELECT (extract(epoch FROM now()) * 1000000)::bigint::text AS us`;
  return rows[0]?.us ?? '';
}

/** "at" of an audit entry in microseconds, read by mc_platform (platform rows only). */
async function platformReadAt(id: string): Promise<string | undefined> {
  const { rows } = await pools.platform.query<{ us: string }>(
    `SELECT (extract(epoch FROM at) * 1000000)::bigint::text AS us FROM app.audit_log WHERE id = $1`,
    [id],
  );
  return rows[0]?.us;
}

const newMember = (tenantId: string) => ({
  tenantId,
  displayName: 'Insert Test',
  contactEmail: `insert-${randomUUID()}@example.test`,
  kind: 'staff' as const,
});

describe('insertMembership (D-066)', () => {
  it('as mc_app: the database sets status invited, with no user', async () => {
    const row = await withTenant(app, f.tenantA, async (tx) => {
      const id = await insertMembership(tx, newMember(f.tenantA));
      return tx.memberships.findUnique({ where: { id } });
    });
    expect(row).toMatchObject({ tenant_id: f.tenantA, status: 'invited', user_id: null });
    expect(row?.can_approve_estimates).toBe(false);
  });

  it('as mc_app: cannot insert into another tenant (row-level security)', async () => {
    await expect(
      withTenant(app, f.tenantA, (tx) => insertMembership(tx, newMember(f.tenantB))),
    ).rejects.toThrow(/row-level security/);
  });

  it('as mc_platform: inserts a first admin, which the policy requires to be invited', async () => {
    const id = await platform.$transaction((tx) => insertMembership(tx, newMember(f.tenantB)));
    const row = await withTenant(app, f.tenantB, (tx) =>
      tx.memberships.findUnique({ where: { id } }),
    );
    expect(row).toMatchObject({ status: 'invited', user_id: null });
  });
});

describe('insertAuditEntry (D-066)', () => {
  it('as mc_app: "at" is the database time of the transaction', async () => {
    const result = await withTenant(app, f.tenantA, async (tx) => {
      const id = await insertAuditEntry(tx, {
        tenantId: f.tenantA,
        actorUserId: f.userId,
        actorKind: 'user',
        action: 'test.insert',
        entityType: 'membership',
        entityId: f.membershipA,
        before: { a: 1 },
        after: { a: 2, note: "quote ' and \\ backslash" },
      });
      const rows = await tx.$queryRaw<{ us: string }[]>`
        SELECT (extract(epoch FROM at) * 1000000)::bigint::text AS us
        FROM app.audit_log WHERE id = ${id}::uuid`;
      const row = await tx.audit_log.findUnique({ where: { id } });
      return { at: rows[0]?.us, now: await txNow(tx), row };
    });
    expect(result.at).toBe(result.now);
    expect(result.row).toMatchObject({
      tenant_id: f.tenantA,
      actor_kind: 'user',
      before: { a: 1 },
      after: { a: 2, note: "quote ' and \\ backslash" },
      under_grace_policy: false,
      reason: null,
    });
  });

  it('as mc_auth: inserts a sign-in entry with no tenant, although it cannot read audit_log', async () => {
    const { id, now } = await withSignIn(auth, f.userId, async (tx) => ({
      id: await insertAuditEntry(tx, {
        tenantId: null,
        actorUserId: f.userId,
        actorKind: 'user',
        action: 'auth.sign_in',
      }),
      now: await txNow(tx),
    }));
    expect(await platformReadAt(id)).toBe(now);
  });

  it('as mc_auth: cannot insert an entry for a tenant (row-level security)', async () => {
    await expect(
      withSignIn(auth, f.userId, (tx) =>
        insertAuditEntry(tx, { tenantId: f.tenantA, actorKind: 'user', action: 'auth.sign_in' }),
      ),
    ).rejects.toThrow(/row-level security/);
  });

  it('as mc_platform: inserts a platform admin entry', async () => {
    const { id, now } = await platform.$transaction(async (tx) => ({
      id: await insertAuditEntry(tx, {
        tenantId: f.tenantA,
        actorUserId: f.userId,
        actorKind: 'platform_admin',
        action: 'platform.test',
        reason: 'insert test',
      }),
      now: await txNow(tx),
    }));
    expect(await platformReadAt(id)).toBe(now);
  });
});

describe('both inserts belong to the caller’s transaction (D-066)', () => {
  it('roll back with it', async () => {
    const ids: { membership?: string; audit?: string } = {};
    await expect(
      withTenant(app, f.tenantA, async (tx) => {
        ids.membership = await insertMembership(tx, newMember(f.tenantA));
        ids.audit = await insertAuditEntry(tx, {
          tenantId: f.tenantA,
          actorKind: 'system',
          action: 'test.rollback',
        });
        throw new Error('caller fails after both inserts');
      }),
    ).rejects.toThrow('caller fails after both inserts');

    // Both inserts ran (an undefined id here would make the counts below match every row).
    const { membership, audit } = ids;
    if (!membership || !audit) throw new Error('the inserts did not run before the failure');
    const left = await withTenant(app, f.tenantA, async (tx) => ({
      memberships: await tx.memberships.count({ where: { id: membership } }),
      audit: await tx.audit_log.count({ where: { id: audit } }),
    }));
    expect(left).toEqual({ memberships: 0, audit: 0 });
  });
});

describe('Prisma create() stays refused for mc_app (D-062, D-064, D-066)', () => {
  it('memberships: Prisma sends status, which mc_app may not set', async () => {
    await expect(
      withTenant(app, f.tenantA, (tx) =>
        tx.memberships.create({
          data: {
            tenant_id: f.tenantA,
            display_name: 'Prisma Create',
            contact_email: `prisma-${randomUUID()}@example.test`,
            kind: 'staff',
          },
        }),
      ),
    ).rejects.toThrow(/permission denied for table memberships/);
  });

  it('audit_log: Prisma sends "at", which no role may set', async () => {
    await expect(
      withTenant(app, f.tenantA, (tx) =>
        tx.audit_log.create({
          data: { tenant_id: f.tenantA, actor_kind: 'user', action: 'prisma.create' },
        }),
      ),
    ).rejects.toThrow(/permission denied for table audit_log/);
  });
});

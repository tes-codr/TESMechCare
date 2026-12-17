import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDbClient, type DbClient } from '../db/prisma.js';
import { seedTwoTenants, type TenantFixture } from '../db/testing/seed-helpers.js';
import { testDatabaseUrl, testPools } from '../db/testing/test-databases.js';
import { withSignIn, withTenant } from '../db/transactions.js';
import { REDACTED } from '../redact.js';
import { AuditService } from './audit.service.js';
import { expectAuditEntry, findAuditEntries } from './testing/expect-audit.js';

// FR-PLT-005, BRD 15: audit.record(tx, …) writes in the caller's transaction, and the test
// helper every later task uses fails when the expected entry is missing (M1-5 (a)).

const pools = testPools();
const client = (role: 'app' | 'auth' | 'platform'): DbClient =>
  createDbClient({ connectionString: testDatabaseUrl(role), maxConnections: 1 });
const app = client('app');
const auth = client('auth');
const platform = client('platform');
const audit = new AuditService();
let f: TenantFixture;

beforeAll(async () => {
  f = await seedTwoTenants(pools);
});

afterAll(async () => {
  await Promise.all([app.$disconnect(), auth.$disconnect(), platform.$disconnect()]);
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

const actorA = () => ({ tenantId: f.tenantA, userId: f.userId, kind: 'user' as const });

describe('FR-PLT-005 audit.record (M1-5 a)', () => {
  it('writes the entry in the caller’s transaction, found by the helper', async () => {
    await withTenant(app, f.tenantA, async (tx) => {
      const id = await audit.record(tx, actorA(), {
        action: 'membership.update',
        entityType: 'membership',
        entityId: f.membershipA,
        before: { display_name: 'Old' },
        after: { display_name: 'New' },
      });
      const row = await expectAuditEntry(tx, {
        action: 'membership.update',
        entityId: f.membershipA,
        tenantId: f.tenantA,
      });
      expect(row.id).toBe(id);
      expect(row).toMatchObject({
        actor_user_id: f.userId,
        actor_kind: 'user',
        before: { display_name: 'Old' },
        after: { display_name: 'New' },
      });
    });
  });

  it('stores no password or token from before/after', async () => {
    const secret = randomBytes(18).toString('base64url');
    const id = await withTenant(app, f.tenantA, (tx) =>
      audit.record(tx, actorA(), {
        action: 'membership.invite',
        entityType: 'membership',
        entityId: f.membershipA,
        after: { email: 'x@example.test', token: secret, nested: { password: secret } },
      }),
    );
    const stored = await withTenant(
      app,
      f.tenantA,
      (tx) =>
        tx.$queryRaw<
          { text: string }[]
        >`SELECT after::text AS text FROM app.audit_log WHERE id = ${id}::uuid`,
    );
    const text = stored[0]?.text ?? '';
    expect(text.includes(secret)).toBe(false);
    expect(text).toContain(REDACTED);
    expect(text).toContain('x@example.test');
  });

  it('rolls back with the caller, so the helper then finds nothing', async () => {
    const entityId = f.membershipA;
    await expect(
      withTenant(app, f.tenantA, async (tx) => {
        await audit.record(tx, actorA(), { action: 'membership.rollback_probe', entityId });
        throw new Error('caller fails');
      }),
    ).rejects.toThrow('caller fails');
    await withTenant(app, f.tenantA, async (tx) => {
      expect(await findAuditEntries(tx, { action: 'membership.rollback_probe' })).toEqual([]);
    });
  });

  it('refuses an action name that is not dotted lower-case', async () => {
    await withTenant(app, f.tenantA, async (tx) => {
      await expect(audit.record(tx, actorA(), { action: 'MembershipInvite' })).rejects.toThrow(
        /dotted lower-case/,
      );
    });
  });

  it('as mc_auth: writes a sign-in entry with no tenant (D-049)', async () => {
    const id = await withSignIn(auth, f.userId, (tx) =>
      audit.record(
        tx,
        { tenantId: null, userId: f.userId, kind: 'user' },
        { action: 'auth.sign_in' },
      ),
    );
    const row = await platform.$transaction((tx) =>
      expectAuditEntry(tx, { action: 'auth.sign_in', actorUserId: f.userId, tenantId: null }),
    );
    expect(row.id).toBe(id);
  });
});

describe('expectAuditEntry test helper (M1-5 a)', () => {
  it('fails when the entry is missing', async () => {
    await withTenant(app, f.tenantA, async (tx) => {
      await expect(
        expectAuditEntry(tx, { action: 'membership.never_written', entityId: f.membershipA }),
      ).rejects.toThrow(/Expected exactly one audit entry .* found 0/);
    });
  });

  it('fails when the entry was written for another tenant', async () => {
    await withTenant(app, f.tenantB, (tx) =>
      audit.record(tx, { tenantId: f.tenantB, kind: 'system' }, { action: 'tenant.other_probe' }),
    );
    await withTenant(app, f.tenantA, async (tx) => {
      await expect(expectAuditEntry(tx, { action: 'tenant.other_probe' })).rejects.toThrow(
        /found 0/,
      );
    });
  });

  it('fails when more than one entry matches', async () => {
    await withTenant(app, f.tenantA, async (tx) => {
      for (const n of [1, 2]) {
        await audit.record(tx, actorA(), { action: 'membership.twice_probe', reason: `run ${n}` });
      }
      await expect(expectAuditEntry(tx, { action: 'membership.twice_probe' })).rejects.toThrow(
        /found 2/,
      );
    });
  });
});

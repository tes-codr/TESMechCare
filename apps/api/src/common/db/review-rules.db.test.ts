import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { normaliseEmail } from '../email.js';
import { seedTwoTenants, sha256, type TenantFixture } from './testing/seed-helpers.js';
import { testPools } from './testing/test-databases.js';

// Rules added by the M1 SQL review (D-064).

const db = testPools();
let f: TenantFixture;

afterAll(async () => {
  await Promise.all(Object.values(db).map((p) => p.end()));
});

beforeAll(async () => {
  f = await seedTwoTenants(db);
});

async function inTx<T>(
  pool: pg.Pool,
  settings: Record<string, string>,
  fn: (c: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    for (const [name, value] of Object.entries(settings)) {
      await c.query('SELECT set_config($1, $2, true)', [name, value]);
    }
    const result = await fn(c);
    await c.query('COMMIT');
    return result;
  } catch (error) {
    await c.query('ROLLBACK');
    throw error;
  } finally {
    c.release();
  }
}

const inTenantA = <T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> =>
  inTx(db.app, { 'app.tenant_id': f.tenantA }, fn);

async function newUser(email = `user-${randomUUID()}@example.test`): Promise<string> {
  const id = randomUUID();
  await db.auth.query(`INSERT INTO app.users (id, email, name) VALUES ($1, $2, 'Test User')`, [
    id,
    email,
  ]);
  return id;
}

describe('roles must match the membership kind', () => {
  let staffMembership: string;
  let distributorMembership: string;

  beforeAll(async () => {
    staffMembership = randomUUID();
    distributorMembership = randomUUID();
    const distributor = randomUUID();
    await inTenantA(async (c) => {
      await c.query(`INSERT INTO app.distributors (id, tenant_id, name) VALUES ($1, $2, 'D1')`, [
        distributor,
        f.tenantA,
      ]);
      await c.query(
        `INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, kind)
         VALUES ($1, $2, 'Staff', 'staff@example.test', 'staff')`,
        [staffMembership, f.tenantA],
      );
      await c.query(
        `INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, kind, distributor_id)
         VALUES ($1, $2, 'Dist', 'dist@example.test', 'distributor', $3)`,
        [distributorMembership, f.tenantA, distributor],
      );
    });
  });

  const addRole = (membershipId: string, kind: string, role: string) =>
    inTenantA((c) =>
      c.query(
        `INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role)
         VALUES ($1, $2, $3, $4)`,
        [f.tenantA, membershipId, kind, role],
      ),
    );

  it('a distributor membership cannot get a staff role', async () => {
    // Declaring the true kind: the CHECK refuses a staff role for a distributor.
    await expect(
      addRole(distributorMembership, 'distributor', 'tenant_admin'),
    ).rejects.toMatchObject({
      code: '23514',
    });
    // Declaring a false kind: the foreign key refuses it.
    await expect(addRole(distributorMembership, 'staff', 'engineer')).rejects.toMatchObject({
      code: '23503',
    });
  });

  it('a staff membership cannot get a distributor role', async () => {
    await expect(addRole(staffMembership, 'staff', 'distributor_admin')).rejects.toMatchObject({
      code: '23514',
    });
    await expect(
      addRole(staffMembership, 'distributor', 'distributor_admin'),
    ).rejects.toMatchObject({
      code: '23503',
    });
  });

  it('matching roles are accepted', async () => {
    await addRole(staffMembership, 'staff', 'engineer');
    await addRole(distributorMembership, 'distributor', 'distributor_engineer');
  });
});

describe('sessions use only the user’s own membership in its tenant', () => {
  async function insertSession(userId: string, tenantId: string, membershipId: string) {
    return inTx(db.auth, {}, async (c) => {
      const device = randomUUID();
      await c.query(
        `INSERT INTO app.user_devices (id, user_id, device_token_hash) VALUES ($1, $2, $3)`,
        [device, userId, sha256(randomBytes(32))],
      );
      await c.query(
        `INSERT INTO app.sessions (token_hash, user_id, device_id, active_tenant_id,
                                   active_membership_id, idle_limit_seconds, absolute_expires_at)
         VALUES ($1, $2, $3, $4, $5, 3600, now() + interval '1 day')`,
        [sha256(randomBytes(32)), userId, device, tenantId, membershipId],
      );
    });
  }

  it('accepts the user’s own membership in its own tenant', async () => {
    await insertSession(f.userId, f.tenantA, f.membershipA);
  });

  it('refuses another user’s membership', async () => {
    const otherUser = await newUser();
    await expect(insertSession(otherUser, f.tenantA, f.membershipA)).rejects.toMatchObject({
      code: '23503',
    });
  });

  it('refuses a tenant that does not match the membership', async () => {
    await expect(insertSession(f.userId, f.tenantB, f.membershipA)).rejects.toMatchObject({
      code: '23503',
    });
  });
});

describe('platform_read_tenant_audit', () => {
  it('refuses a user who is not a TES admin', async () => {
    await expect(
      inTx(db.platform, { 'app.user_id': f.userId }, (c) =>
        c.query(`SELECT * FROM app.platform_read_tenant_audit($1, 'support case')`, [f.tenantA]),
      ),
    ).rejects.toMatchObject({ code: '42501', message: 'not a platform admin' });
  });
});

describe('audit entries written by mc_app', () => {
  it('cannot set the audit time', async () => {
    await expect(
      inTenantA((c) =>
        c.query(
          `INSERT INTO app.audit_log (tenant_id, actor_kind, action, at)
           VALUES ($1, 'user', 'test.backdated', now() - interval '1 year')`,
          [f.tenantA],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it("cannot use actor_kind 'platform_admin'", async () => {
    await expect(
      inTenantA((c) =>
        c.query(
          `INSERT INTO app.audit_log (tenant_id, actor_kind, action)
           VALUES ($1, 'platform_admin', 'test.impersonation')`,
          [f.tenantA],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('can write a user entry, timed by the database', async () => {
    const { rows } = await inTenantA((c) =>
      c.query<{ recent: boolean }>(
        `INSERT INTO app.audit_log (tenant_id, actor_kind, action)
         VALUES ($1, 'user', 'test.ok') RETURNING (now() - at) < interval '1 minute' AS recent`,
        [f.tenantA],
      ),
    );
    expect(rows).toEqual([{ recent: true }]);
  });
});

describe('a deactivated user cannot accept an invitation', () => {
  it('returns no row and leaves the membership invited', async () => {
    const email = `person-${randomUUID()}@example.test`;
    const membershipId = randomUUID();
    const tokenHash = sha256(randomBytes(32));
    await inTenantA(async (c) => {
      await c.query(
        `INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, kind)
         VALUES ($1, $2, 'Invitee', $3, 'staff')`,
        [membershipId, f.tenantA, email],
      );
      await c.query(
        `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '1 day')`,
        [f.tenantA, membershipId, email, tokenHash],
      );
    });
    const userId = await newUser(email);
    await db.auth.query(`UPDATE app.users SET status = 'deactivated' WHERE id = $1`, [userId]);

    const accepted = await db.auth.query('SELECT * FROM app.accept_invitation($1, $2)', [
      tokenHash,
      userId,
    ]);
    expect(accepted.rowCount).toBe(0);
    const { rows } = await inTenantA((c) =>
      c.query('SELECT user_id, status FROM app.memberships WHERE id = $1', [membershipId]),
    );
    expect(rows).toEqual([{ user_id: null, status: 'invited' }]);
  });
});

describe('emails are stored lower-case', () => {
  it('the database refuses a mixed-case email for a user and for an email change', async () => {
    await expect(newUser(`Mixed-${randomUUID()}@Example.TEST`)).rejects.toMatchObject({
      code: '23514',
    });
    await expect(
      db.auth.query(
        `INSERT INTO app.email_change_requests (user_id, new_email, token_hash, expires_at)
         VALUES ($1, $2, $3, now() + interval '30 minutes')`,
        [f.userId, `New-${randomUUID()}@Example.TEST`, sha256(randomBytes(32))],
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('sign-in lookup finds the user whatever case is typed', async () => {
    const local = `asha-${randomUUID()}`;
    const userId = await newUser(normaliseEmail(`  ${local.toUpperCase()}@Example.TEST `));
    for (const typed of [
      `${local}@example.test`,
      `${local.toUpperCase()}@EXAMPLE.TEST`,
      `  ${local}@Example.Test\t`,
    ]) {
      const { rows } = await db.auth.query<{ id: string }>(
        'SELECT id FROM app.users WHERE email = $1',
        [normaliseEmail(typed)],
      );
      expect({ typed, rows }).toEqual({ typed, rows: [{ id: userId }] });
    }
  });
});

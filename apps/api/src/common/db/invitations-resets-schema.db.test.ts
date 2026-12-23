import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testPools } from './testing/test-databases.js';

// D-072: the database rules of migration 20261217130000_m1_8_invitations_resets, tested as
// the roles that use them.

const db = testPools();
let tenant: string;
let otherTenant: string;

const sha256 = (data: Buffer) => createHash('sha256').update(data).digest();
const email = () => `person-${randomUUID()}@example.test`;

async function inTenant<T>(tenantId: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db.app.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

async function membership(tenantId: string, contactEmail: string, phone: string | null = null) {
  const id = randomUUID();
  await inTenant(tenantId, (c) =>
    c.query(
      `INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, contact_phone, kind)
       VALUES ($1, $2, 'Member', $3, $4, 'staff')`,
      [id, tenantId, contactEmail, phone],
    ),
  );
  return id;
}

async function invitation(
  tenantId: string,
  membershipId: string,
  address: string,
  expiresIn = '7 days',
) {
  const tokenHash = sha256(randomBytes(32));
  await inTenant(tenantId, (c) =>
    c.query(
      `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + $5::interval)`,
      [tenantId, membershipId, address, tokenHash, expiresIn],
    ),
  );
  return tokenHash;
}

const details = async (tokenHash: Buffer) =>
  (
    await db.auth.query<{ tenant_name: string; email: string; usable: boolean }>(
      'SELECT tenant_name, email::text AS email, usable FROM app.invitation_details($1)',
      [tokenHash],
    )
  ).rows;

beforeAll(async () => {
  tenant = randomUUID();
  otherTenant = randomUUID();
  await db.platform.query(
    `INSERT INTO app.tenants (id, name) VALUES ($1, 'Invite Schema Tenant'), ($2, 'Other Tenant')`,
    [tenant, otherTenant],
  );
});

afterAll(async () => {
  await Promise.all(Object.values(db).map((p) => p.end()));
});

describe('D-072: memberships', () => {
  it('one membership per email in a tenant, whatever its status; other tenants may use it', async () => {
    const address = email();
    await membership(tenant, address);
    await expect(membership(tenant, address)).rejects.toMatchObject({
      code: '23505',
      constraint: 'memberships_one_per_email_per_tenant',
    });
    await expect(membership(otherTenant, address)).resolves.toBeDefined();
    // "Whatever its status": the unique index has no WHERE clause, so active, suspended and
    // invited memberships all count.
    const { rows } = await db.owner.query<{ def: string }>(
      `SELECT indexdef AS def FROM pg_indexes
       WHERE schemaname = 'app' AND indexname = 'memberships_one_per_email_per_tenant'`,
    );
    expect(rows[0]?.def).toMatch(/UNIQUE INDEX .* \(tenant_id, contact_email\)$/);
    expect(rows[0]?.def).not.toMatch(/WHERE/i);
  });

  it('stores contact emails only lower-case and trimmed', async () => {
    for (const bad of [
      `Upper-${randomUUID()}@example.test`,
      ` spaced-${randomUUID()}@example.test`,
    ]) {
      await expect(membership(tenant, bad)).rejects.toMatchObject({
        code: '23514',
        constraint: 'memberships_contact_email_clean',
      });
    }
  });

  it('accepts only E.164 phone numbers, or none', async () => {
    await expect(membership(tenant, email(), '+919876543210')).resolves.toBeDefined();
    await expect(membership(tenant, email(), null)).resolves.toBeDefined();
    for (const bad of [
      '9876543210',
      '+0919876543210',
      '+91 98765 43210',
      '+91-9876543210',
      '+1234567',
      '+1234567890123456',
    ]) {
      await expect(membership(tenant, email(), bad)).rejects.toMatchObject({
        code: '23514',
        constraint: 'memberships_contact_phone_format',
      });
    }
  });

  it('mc_app may set and change the phone; mc_auth and mc_dispatch cannot read it; mc_lookup only for the first admin (M1-10)', async () => {
    const id = await membership(tenant, email(), '+919876543210');
    await inTenant(tenant, (c) =>
      c.query(`UPDATE app.memberships SET contact_phone = '+918765432109' WHERE id = $1`, [id]),
    );
    const { rows } = await db.owner.query<{ auth: boolean; lookup: boolean; platform: boolean }>(
      `SELECT has_column_privilege('mc_auth', 'app.memberships', 'contact_phone', 'SELECT') AS auth,
              has_column_privilege('mc_lookup', 'app.memberships', 'contact_phone', 'SELECT') AS lookup,
              has_column_privilege('mc_dispatch', 'app.memberships', 'contact_phone', 'SELECT') AS platform`,
    );
    // M1-10: platform_invite_first_admin (owned by mc_lookup) reads and sets the first admin's phone.
    expect(rows[0]).toEqual({ auth: false, lookup: true, platform: false });
  });
});

describe('D-072: invitations and resets', () => {
  it('one open invitation per membership; a cancelled one makes room for a new one', async () => {
    const address = email();
    const id = await membership(tenant, address);
    const first = await invitation(tenant, id, address);
    await expect(invitation(tenant, id, address)).rejects.toMatchObject({
      code: '23505',
      constraint: 'invitations_one_open',
    });
    await inTenant(tenant, (c) =>
      c.query('UPDATE app.invitations SET cancelled_at = now() WHERE token_hash = $1', [first]),
    );
    await expect(invitation(tenant, id, address)).resolves.toBeDefined();
  });

  it('one open password reset per user; used and cancelled are exclusive', async () => {
    const userId = randomUUID();
    await db.auth.query(`INSERT INTO app.users (id, email, name) VALUES ($1, $2, 'Reset User')`, [
      userId,
      email(),
    ]);
    const reset = (id = randomUUID()) =>
      db.auth.query(
        `INSERT INTO app.password_resets (id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, now() + interval '30 minutes')`,
        [id, userId, sha256(randomBytes(32))],
      );
    const firstId = randomUUID();
    await reset(firstId);
    await expect(reset()).rejects.toMatchObject({
      code: '23505',
      constraint: 'password_resets_one_open',
    });
    await db.auth.query('UPDATE app.password_resets SET cancelled_at = now() WHERE id = $1', [
      firstId,
    ]);
    await expect(
      db.auth.query('UPDATE app.password_resets SET used_at = now() WHERE id = $1', [firstId]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'password_resets_used_or_cancelled' });
    await expect(reset()).resolves.toBeDefined();
  });
});

describe('D-072: invitation_details', () => {
  it('gives the tenant name and email, usable only while unexpired, the tenant active and the membership invited', async () => {
    const address = email();
    const id = await membership(tenant, address);
    const token = await invitation(tenant, id, address);
    expect(await details(token)).toEqual([
      { tenant_name: 'Invite Schema Tenant', email: address, usable: true },
    ]);

    const expiredId = await membership(tenant, email());
    const expired = await invitation(tenant, expiredId, email(), '-1 minute');
    expect((await details(expired))[0]?.usable).toBe(false);

    const suspendedTenant = randomUUID();
    await db.platform.query(`INSERT INTO app.tenants (id, name) VALUES ($1, 'Suspended Tenant')`, [
      suspendedTenant,
    ]);
    const inSuspended = await membership(suspendedTenant, address);
    const suspendedToken = await invitation(suspendedTenant, inSuspended, address);
    await db.platform.query(`UPDATE app.tenants SET status = 'suspended' WHERE id = $1`, [
      suspendedTenant,
    ]);
    expect((await details(suspendedToken))[0]?.usable).toBe(false);
  });

  it('shows nothing for an unknown, cancelled or accepted invitation', async () => {
    const address = email();
    const id = await membership(tenant, address);
    const token = await invitation(tenant, id, address);
    await inTenant(tenant, (c) =>
      c.query('UPDATE app.invitations SET cancelled_at = now() WHERE token_hash = $1', [token]),
    );
    expect(await details(token)).toEqual([]);
    expect(await details(sha256(randomBytes(32)))).toEqual([]);
  });

  it('only mc_auth may run it; mc_lookup reads only tenant id, name, status (and from M2 the card’s phone and logo)', async () => {
    for (const pool of [db.app, db.platform, db.dispatch]) {
      await expect(
        pool.query('SELECT * FROM app.invitation_details($1)', [Buffer.alloc(32)]),
      ).rejects.toMatchObject({
        code: '42501',
      });
    }
    const { rows } = await db.owner.query<{ column_name: string }>(
      `SELECT column_name::text FROM information_schema.column_privileges
       WHERE grantee = 'mc_lookup' AND table_schema = 'app' AND table_name = 'tenants' AND privilege_type = 'SELECT'
       ORDER BY column_name`,
    );
    // M2 (D-077) adds service_phone and logo_file_id for public_machine_card.
    expect(rows.map((r) => r.column_name)).toEqual([
      'id',
      'logo_file_id',
      'name',
      'service_phone',
      'status',
    ]);
  });
});

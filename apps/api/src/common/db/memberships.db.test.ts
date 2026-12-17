import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256 } from './testing/seed-helpers.js';
import { testDatabaseUrl, testPools } from './testing/test-databases.js';

// Membership and invitation rules (D-062): only accept_invitation links a user; mc_app
// cannot set user_id, tenant_id or kind, nor edit an invitation except to cancel it.

const db = testPools();
const tenant = randomUUID();

async function inTenant<T>(
  pool: pg.Pool,
  fn: (c: pg.PoolClient) => Promise<T>,
  tenantId = tenant,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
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

interface Invitation {
  membershipId: string;
  tokenHash: Buffer;
  email: string;
}

/** An invited staff membership with one invitation, created by mc_app in the test tenant. */
async function invite(email: string, expiresIn = '1 day', tenantId = tenant): Promise<Invitation> {
  const membershipId = randomUUID();
  const tokenHash = sha256(randomBytes(32));
  await inTenant(
    db.app,
    async (c) => {
      // Membership emails are stored lower-case and trimmed (D-072); the invitation keeps the
      // address as given, so accept_invitation's case-insensitive match is still tested.
      await c.query(
        `INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, kind)
         VALUES ($1, $2, 'Invitee', $3, 'staff')`,
        [membershipId, tenantId, email.trim().toLowerCase()],
      );
      await c.query(
        `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, now() + $5::interval)`,
        [tenantId, membershipId, email, tokenHash, expiresIn],
      );
    },
    tenantId,
  );
  return { membershipId, tokenHash, email };
}

async function newUser(email: string): Promise<string> {
  const id = randomUUID();
  await db.auth.query(`INSERT INTO app.users (id, email, name) VALUES ($1, $2, 'Test User')`, [
    id,
    email,
  ]);
  return id;
}

async function accept(tokenHash: Buffer, userId: string): Promise<number> {
  const { rowCount } = await db.auth.query('SELECT * FROM app.accept_invitation($1, $2)', [
    tokenHash,
    userId,
  ]);
  return rowCount ?? 0;
}

async function membership(id: string): Promise<{ user_id: string | null; status: string }> {
  const { rows } = await inTenant(db.app, (c) =>
    c.query<{ user_id: string | null; status: string }>(
      'SELECT user_id, status FROM app.memberships WHERE id = $1',
      [id],
    ),
  );
  if (!rows[0]) throw new Error('membership not found');
  return rows[0];
}

const email = (): string => `person-${randomUUID()}@example.test`;

beforeAll(async () => {
  await db.platform.query(`INSERT INTO app.tenants (id, name) VALUES ($1, 'Membership Tenant')`, [
    tenant,
  ]);
});

afterAll(async () => {
  await Promise.all(Object.values(db).map((p) => p.end()));
});

describe('memberships: mc_app cannot link users or change identity columns (D-062)', () => {
  it('cannot set user_id on insert', async () => {
    const userId = await newUser(email());
    await expect(
      inTenant(db.app, (c) =>
        c.query(
          `INSERT INTO app.memberships (tenant_id, display_name, contact_email, kind, user_id)
           VALUES ($1, 'X', 'x@example.test', 'staff', $2)`,
          [tenant, userId],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('cannot set status on insert; new memberships start invited', async () => {
    await expect(
      inTenant(db.app, (c) =>
        c.query(
          `INSERT INTO app.memberships (tenant_id, display_name, contact_email, kind, status)
           VALUES ($1, 'X', 'x@example.test', 'staff', 'invited')`,
          [tenant],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    const { membershipId } = await invite(email());
    expect(await membership(membershipId)).toEqual({ user_id: null, status: 'invited' });
  });

  it.each([
    ['user_id', `'${randomUUID()}'`],
    ['tenant_id', `'${randomUUID()}'`],
    ['kind', `'distributor'`],
  ])('cannot change %s after creation', async (column, value) => {
    const { membershipId } = await invite(email());
    await expect(
      inTenant(db.app, (c) =>
        c.query(`UPDATE app.memberships SET ${column} = ${value} WHERE id = $1`, [membershipId]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('cannot activate an invited membership itself (no user)', async () => {
    const { membershipId } = await invite(email());
    await expect(
      inTenant(db.app, (c) =>
        c.query(`UPDATE app.memberships SET status = 'active' WHERE id = $1`, [membershipId]),
      ),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('invitations: mc_app can only cancel (D-062)', () => {
  it.each([
    ['accepted_at', 'now()'],
    ['membership_id', `'${randomUUID()}'`],
    ['email', `'other@example.test'`],
    ['token_hash', `'\\x01'`],
    ['expires_at', `now() + interval '30 days'`],
  ])('cannot change %s on an existing invitation', async (column, value) => {
    const inv = await invite(email());
    await expect(
      inTenant(db.app, (c) =>
        c.query(`UPDATE app.invitations SET ${column} = ${value} WHERE token_hash = $1`, [
          inv.tokenHash,
        ]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('cannot create an invitation that is already accepted', async () => {
    const { membershipId } = await invite(email());
    await expect(
      inTenant(db.app, (c) =>
        c.query(
          `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at, accepted_at)
           VALUES ($1, $2, 'x@example.test', $3, now() + interval '1 day', now())`,
          [tenant, membershipId, sha256(randomBytes(32))],
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('can cancel; a cancelled invitation cannot be shown or accepted', async () => {
    const inv = await invite(email());
    const userId = await newUser(inv.email);
    await inTenant(db.app, (c) =>
      c.query('UPDATE app.invitations SET cancelled_at = now() WHERE token_hash = $1', [
        inv.tokenHash,
      ]),
    );
    const shown = await db.auth.query('SELECT * FROM app.resolve_invitation($1)', [inv.tokenHash]);
    expect(shown.rowCount).toBe(0);
    expect(await accept(inv.tokenHash, userId)).toBe(0);
    expect(await membership(inv.membershipId)).toEqual({ user_id: null, status: 'invited' });
  });
});

describe('accept_invitation: the only way to link a user (D-062)', () => {
  it('links a user whose email matches, ignoring case', async () => {
    const address = email();
    const inv = await invite(address.toUpperCase());
    const userId = await newUser(address);
    expect(await accept(inv.tokenHash, userId)).toBe(1);
    expect(await membership(inv.membershipId)).toEqual({ user_id: userId, status: 'active' });
  });

  it('refuses a user whose email does not match', async () => {
    const inv = await invite(email());
    const other = await newUser(email());
    expect(await accept(inv.tokenHash, other)).toBe(0);
    expect(await membership(inv.membershipId)).toEqual({ user_id: null, status: 'invited' });
  });

  it('refuses a used invitation', async () => {
    const inv = await invite(email());
    const userId = await newUser(inv.email);
    expect(await accept(inv.tokenHash, userId)).toBe(1);
    expect(await accept(inv.tokenHash, userId)).toBe(0);
  });

  it('refuses an expired invitation', async () => {
    const inv = await invite(email(), '-1 minute');
    const userId = await newUser(inv.email);
    expect(await accept(inv.tokenHash, userId)).toBe(0);
  });

  it('refuses a membership that is no longer invited', async () => {
    const inv = await invite(email());
    const userId = await newUser(inv.email);
    // A second invitation for the same membership, after the first was accepted.
    expect(await accept(inv.tokenHash, userId)).toBe(1);
    // The second invitation matches its user's email and that user has no membership in the
    // tenant, so only the membership no longer being 'invited' can refuse it.
    const second = sha256(randomBytes(32));
    const secondEmail = email();
    await inTenant(db.app, (c) =>
      c.query(
        `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at)
         VALUES ($1, $2, $3, $4, now() + interval '1 day')`,
        [tenant, inv.membershipId, secondEmail, second],
      ),
    );
    const otherUser = await newUser(secondEmail);
    expect(await accept(second, otherUser)).toBe(0);
    expect(await membership(inv.membershipId)).toEqual({ user_id: userId, status: 'active' });
  });

  it('refuses anyone in platform_admins', async () => {
    const inv = await invite(email());
    const userId = await newUser(inv.email);
    // platform_admins is changed only by the TES admin command (M1-9); the owner stands in here.
    await db.owner.query('INSERT INTO app.platform_admins (user_id) VALUES ($1)', [userId]);
    expect(await accept(inv.tokenHash, userId)).toBe(0);
    expect(await membership(inv.membershipId)).toEqual({ user_id: null, status: 'invited' });
  });

  it('lets only one of two people accepting at the same time succeed', async () => {
    const inv = await invite(email());
    const invitee = await newUser(inv.email);
    const otherPerson = await newUser(email());

    // Two separate connections, as two simultaneous requests would use.
    const first = new pg.Client({ connectionString: testDatabaseUrl('auth') });
    const second = new pg.Client({ connectionString: testDatabaseUrl('auth') });
    await Promise.all([first.connect(), second.connect()]);
    try {
      await first.query('BEGIN');
      const firstResult = await first.query('SELECT * FROM app.accept_invitation($1, $2)', [
        inv.tokenHash,
        invitee,
      ]);
      expect(firstResult.rowCount).toBe(1);

      // The second acceptance must wait for the first transaction's lock on the invitation.
      let secondDone = false;
      const secondCall = second
        .query('SELECT * FROM app.accept_invitation($1, $2)', [inv.tokenHash, otherPerson])
        .then((r) => {
          secondDone = true;
          return r;
        });
      await new Promise((r) => setTimeout(r, 300));
      expect(secondDone).toBe(false);

      await first.query('COMMIT');
      const secondResult = await secondCall;
      expect(secondResult.rowCount).toBe(0);

      // The same invitee retrying at once also gets nothing.
      const retry = await second.query('SELECT * FROM app.accept_invitation($1, $2)', [
        inv.tokenHash,
        invitee,
      ]);
      expect(retry.rowCount).toBe(0);
    } finally {
      await Promise.all([first.end(), second.end()]);
    }
    expect(await membership(inv.membershipId)).toEqual({ user_id: invitee, status: 'active' });
  });
});

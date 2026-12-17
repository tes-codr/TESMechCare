import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import type { TestRole } from './test-databases.js';

// Shared fixtures for database tests: tenants and an active member, created through the
// same roles and functions the application uses. Every run uses fresh IDs.

export const sha256 = (data: Buffer): Buffer => createHash('sha256').update(data).digest();

export interface TenantFixture {
  tenantA: string;
  tenantB: string;
  membershipA: string;
  membershipB: string;
  userId: string;
}

/** A TES admin for fixtures; platform_admins is changed only by the owner here (M1-9 command). */
export async function seedPlatformAdmin(db: Record<TestRole, pg.Pool>): Promise<string> {
  const id = randomUUID();
  await db.auth.query(
    `INSERT INTO app.users (id, email, name) VALUES ($1, $2, 'Fixture TES admin')`,
    [id, `tes-${id}@example.test`],
  );
  await db.owner.query('INSERT INTO app.platform_admins (user_id) VALUES ($1)', [id]);
  return id;
}

/**
 * Two tenants with an invited first admin each, invited through platform_invite_first_admin
 * (the only way, M1-10); the user accepts tenant A's invitation.
 */
export async function seedTwoTenants(db: Record<TestRole, pg.Pool>): Promise<TenantFixture> {
  const fixture: TenantFixture = {
    tenantA: randomUUID(),
    tenantB: randomUUID(),
    membershipA: '',
    membershipB: '',
    userId: randomUUID(),
  };
  const tokenHash = sha256(randomBytes(32));
  const userEmail = `user-${fixture.userId}@example.test`;
  const tesAdmin = await seedPlatformAdmin(db);

  const platform = await db.platform.connect();
  try {
    await platform.query('BEGIN');
    await platform.query(`SELECT set_config('app.user_id', $1, true)`, [tesAdmin]);
    for (const [tenantId, name, email, hash] of [
      [fixture.tenantA, 'Fixture Tenant A', userEmail, tokenHash],
      [
        fixture.tenantB,
        'Fixture Tenant B',
        `admin-${fixture.tenantB}@example.test`,
        sha256(randomBytes(32)),
      ],
    ] as const) {
      await platform.query('INSERT INTO app.tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
      const { rows } = await platform.query<{ membership_id: string }>(
        `SELECT membership_id FROM app.platform_invite_first_admin($1, 'Fixture Admin', $2, NULL, $3,
           now() + interval '1 day')`,
        [tenantId, email, hash],
      );
      if (!rows[0]) throw new Error('fixture first admin was not invited');
      if (tenantId === fixture.tenantA) fixture.membershipA = rows[0].membership_id;
      else fixture.membershipB = rows[0].membership_id;
    }
    await platform.query('COMMIT');
  } catch (error) {
    await platform.query('ROLLBACK');
    throw error;
  } finally {
    platform.release();
  }

  await db.auth.query(`INSERT INTO app.users (id, email, name) VALUES ($1, $2, 'Fixture User')`, [
    fixture.userId,
    userEmail,
  ]);
  const accepted = await db.auth.query('SELECT * FROM app.accept_invitation($1, $2)', [
    tokenHash,
    fixture.userId,
  ]);
  if (accepted.rowCount !== 1) throw new Error('fixture invitation was not accepted');
  return fixture;
}

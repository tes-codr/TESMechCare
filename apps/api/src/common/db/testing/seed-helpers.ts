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

/** Two tenants with an invited first admin each; the user accepts tenant A's invitation. */
export async function seedTwoTenants(db: Record<TestRole, pg.Pool>): Promise<TenantFixture> {
  const fixture: TenantFixture = {
    tenantA: randomUUID(),
    tenantB: randomUUID(),
    membershipA: randomUUID(),
    membershipB: randomUUID(),
    userId: randomUUID(),
  };
  const tokenHash = sha256(randomBytes(32));
  const userEmail = `user-${fixture.userId}@example.test`;

  const platform = await db.platform.connect();
  try {
    await platform.query('BEGIN');
    for (const [tenantId, membershipId, name] of [
      [fixture.tenantA, fixture.membershipA, 'Fixture Tenant A'],
      [fixture.tenantB, fixture.membershipB, 'Fixture Tenant B'],
    ] as const) {
      await platform.query('INSERT INTO app.tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
      await platform.query(
        `INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, kind, status)
         VALUES ($1, $2, 'Fixture Admin', $3, 'staff', 'invited')`,
        [membershipId, tenantId, `admin-${membershipId}@example.test`],
      );
    }
    await platform.query(
      `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 day')`,
      [fixture.tenantA, fixture.membershipA, userEmail, tokenHash],
    );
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

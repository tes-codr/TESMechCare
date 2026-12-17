import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { testPools } from './testing/test-databases.js';

// Schema review items 1 to 4 (D-043 to D-046), against the local PostgreSQL with the M1
// migrations applied. Each pool has one connection, so consecutive transactions are
// guaranteed to reuse the same pooled connection. The describe blocks run in file order:
// item 3 accepts the invitation that item 1's sign-in test relies on.

const db = testPools();

type Settings = Partial<Record<'app.tenant_id' | 'app.user_id', string>>;

/** Runs fn in one transaction with transaction-local settings, as withTenant() will. */
async function inTx<T>(
  p: pg.Pool,
  settings: Settings,
  fn: (c: pg.PoolClient) => Promise<T>,
): Promise<T> {
  const client = await p.connect();
  try {
    await client.query('BEGIN');
    for (const [name, value] of Object.entries(settings)) {
      await client.query('SELECT set_config($1, $2, true)', [name, value]);
    }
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

async function backendPid(p: pg.Pool): Promise<number> {
  const { rows } = await p.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
  const pid = rows[0]?.pid;
  if (pid === undefined) throw new Error('no backend pid');
  return pid;
}

const hash = (token: Buffer): Buffer => createHash('sha256').update(token).digest();

const tenantA = randomUUID();
const tenantB = randomUUID();
const adminMembershipA = randomUUID();
const adminMembershipB = randomUUID();
const userId = randomUUID();
const inviteToken = randomBytes(32);
const inviteTokenHash = hash(inviteToken);

beforeAll(async () => {
  // TES platform admin creates two tenants, each with an invited first admin (D-047).
  await inTx(db.platform, {}, async (c) => {
    for (const [tenantId, membershipId, name] of [
      [tenantA, adminMembershipA, 'Tenant A'],
      [tenantB, adminMembershipB, 'Tenant B'],
    ] as const) {
      await c.query('INSERT INTO app.tenants (id, name) VALUES ($1, $2)', [tenantId, name]);
      await c.query(
        `INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, kind, status)
         VALUES ($1, $2, 'First Admin', $3, 'staff', 'invited')`,
        [membershipId, tenantId, `admin-${membershipId}@example.test`],
      );
      await c.query(
        `INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role)
         VALUES ($1, $2, 'staff', 'tenant_admin')`,
        [tenantId, membershipId],
      );
    }
    await c.query(
      `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 day')`,
      // The invitation email matches the user who will accept it (D-062).
      [tenantA, adminMembershipA, `user-${userId}@example.test`, inviteTokenHash],
    );
  });

  // The invited person signs up (identity data is mc_auth only, D-048).
  await inTx(db.auth, {}, (c) =>
    c.query(`INSERT INTO app.users (id, email, name) VALUES ($1, $2, 'Asha Admin')`, [
      userId,
      `user-${userId}@example.test`,
    ]),
  );
});

afterAll(async () => {
  await Promise.all(Object.values(db).map((p) => p.end()));
});

describe('Item 3: lookup functions (D-045)', () => {
  it('are owned by mc_lookup, SECURITY DEFINER, with a fixed search_path and no PUBLIC EXECUTE', async () => {
    const { rows } = await db.owner.query<{
      proname: string;
      owner: string;
      prosecdef: boolean;
      proconfig: string[];
      grantees: string[];
    }>(`
      SELECT p.proname, pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig,
             array(SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END
                   FROM aclexplode(p.proacl) a WHERE a.privilege_type = 'EXECUTE'
                   ORDER BY 1)::text[] AS grantees
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'app'
        AND p.proname IN ('resolve_invitation', 'accept_invitation', 'platform_read_tenant_audit')
      ORDER BY p.proname`);

    expect(rows).toEqual([
      {
        proname: 'accept_invitation',
        owner: 'mc_lookup',
        prosecdef: true,
        proconfig: ['search_path=pg_catalog, app, pg_temp'],
        grantees: ['mc_auth', 'mc_lookup'],
      },
      {
        proname: 'platform_read_tenant_audit',
        owner: 'mc_lookup',
        prosecdef: true,
        proconfig: ['search_path=pg_catalog, app, pg_temp'],
        grantees: ['mc_lookup', 'mc_platform'],
      },
      {
        proname: 'resolve_invitation',
        owner: 'mc_lookup',
        prosecdef: true,
        proconfig: ['search_path=pg_catalog, app, pg_temp'],
        grantees: ['mc_auth', 'mc_lookup'],
      },
    ]);
  });

  it('mc_lookup cannot log in, cannot create objects, and no role bypasses RLS', async () => {
    const { rows } = await db.owner.query<{
      rolname: string;
      rolcanlogin: boolean;
      rolbypassrls: boolean;
      rolsuper: boolean;
      can_create: boolean;
    }>(`
      SELECT rolname, rolcanlogin, rolbypassrls, rolsuper,
             has_schema_privilege(rolname, 'app', 'CREATE') AS can_create
      FROM pg_roles WHERE rolname LIKE 'mc\\_%' ORDER BY rolname`);
    const lookup = rows.find((r) => r.rolname === 'mc_lookup');
    expect(lookup).toMatchObject({ rolcanlogin: false, can_create: false });
    expect(rows.filter((r) => r.rolbypassrls || r.rolsuper)).toEqual([]);
  });

  it('mc_app can call none of the lookup functions and cannot read identity tables', async () => {
    await expect(
      db.app.query('SELECT * FROM app.resolve_invitation($1)', [inviteTokenHash]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      db.app.query('SELECT * FROM app.accept_invitation($1, $2)', [inviteTokenHash, userId]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      db.app.query(`SELECT * FROM app.platform_read_tenant_audit($1, 'x')`, [tenantA]),
    ).rejects.toMatchObject({ code: '42501' });
    for (const table of ['users', 'user_identities', 'sessions', 'password_resets']) {
      await expect(db.app.query(`SELECT 1 FROM app.${table} LIMIT 1`)).rejects.toMatchObject({
        code: '42501',
      });
    }
  });

  it('resolve_invitation returns one row for a known hash and none for an unknown one', async () => {
    const known = await db.auth.query('SELECT * FROM app.resolve_invitation($1)', [
      inviteTokenHash,
    ]);
    expect(known.rows).toHaveLength(1);
    expect(known.rows[0]).toMatchObject({
      tenant_id: tenantA,
      membership_id: adminMembershipA,
      expired: false,
    });

    const unknown = await db.auth.query('SELECT * FROM app.resolve_invitation($1)', [
      hash(randomBytes(32)),
    ]);
    expect(unknown.rows).toHaveLength(0);
  });

  it('accept_invitation activates the membership once, and mc_auth cannot update memberships directly', async () => {
    await expect(
      db.auth.query(`UPDATE app.memberships SET status = 'active' WHERE id = $1`, [
        adminMembershipB,
      ]),
    ).rejects.toMatchObject({ code: '42501' });

    const first = await inTx(db.auth, {}, (c) =>
      c.query('SELECT * FROM app.accept_invitation($1, $2)', [inviteTokenHash, userId]),
    );
    expect(first.rows).toEqual([{ tenant_id: tenantA, membership_id: adminMembershipA }]);

    const second = await inTx(db.auth, {}, (c) =>
      c.query('SELECT * FROM app.accept_invitation($1, $2)', [inviteTokenHash, userId]),
    );
    expect(second.rows).toHaveLength(0);

    const membership = await inTx(db.app, { 'app.tenant_id': tenantA }, (c) =>
      c.query('SELECT user_id, status FROM app.memberships WHERE id = $1', [adminMembershipA]),
    );
    expect(membership.rows).toEqual([{ user_id: userId, status: 'active' }]);
  });

  it('platform_read_tenant_audit needs a user and a reason, audits the read, and is the only way to read tenant rows', async () => {
    // A TES admin (D-064). platform_admins is changed only by the TES admin command (M1-9);
    // the table owner stands in for it here.
    const tesAdmin = randomUUID();
    await db.auth.query(`INSERT INTO app.users (id, email, name) VALUES ($1, $2, 'TES Admin')`, [
      tesAdmin,
      `tes-${tesAdmin}@example.test`,
    ]);
    await db.owner.query('INSERT INTO app.platform_admins (user_id) VALUES ($1)', [tesAdmin]);

    await expect(
      inTx(db.platform, {}, (c) =>
        c.query(`SELECT * FROM app.platform_read_tenant_audit($1, 'support case')`, [tenantA]),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      inTx(db.platform, { 'app.user_id': tesAdmin }, (c) =>
        c.query(`SELECT * FROM app.platform_read_tenant_audit($1, '  ')`, [tenantA]),
      ),
    ).rejects.toMatchObject({ code: '22023' });

    const direct = await db.platform.query(
      `SELECT action FROM app.audit_log WHERE tenant_id = $1 AND actor_kind = 'user'`,
      [tenantA],
    );
    expect(direct.rows).toEqual([]);

    const viaFunction = await inTx(db.platform, { 'app.user_id': tesAdmin }, (c) =>
      c.query<{ action: string; actor_kind: string; reason: string | null }>(
        `SELECT action, actor_kind, reason FROM app.platform_read_tenant_audit($1, 'support case 42')`,
        [tenantA],
      ),
    );
    expect(viaFunction.rows.map((r) => r.action)).toContain('invitation.accepted');
    expect(viaFunction.rows).toContainEqual({
      action: 'audit.read',
      actor_kind: 'platform_admin',
      reason: 'support case 42',
    });
  });
});

describe('Item 1: NULLIF settings on a reused pooled connection (D-043)', () => {
  it('a tenant request followed by a sign-in on the same mc_app connection returns no rows, not an error', async () => {
    const pidBefore = await backendPid(db.app);

    const tenantRows = await inTx(db.app, { 'app.tenant_id': tenantA }, (c) =>
      c.query<{ tenant_id: string }>('SELECT tenant_id FROM app.memberships'),
    );
    expect(tenantRows.rows.length).toBeGreaterThan(0);
    expect(new Set(tenantRows.rows.map((r) => r.tenant_id))).toEqual(new Set([tenantA]));

    // Same connection, next transaction sets only the user ID, as sign-in does.
    const signIn = await inTx(db.app, { 'app.user_id': userId }, (c) =>
      c.query('SELECT id FROM app.memberships'),
    );
    expect(signIn.rows).toEqual([]);
    expect(await backendPid(db.app)).toBe(pidBefore);

    // Proof that the trap exists: the leftover setting is '' and a plain cast fails.
    const leftover = await db.app.query<{ value: string }>(
      `SELECT current_setting('app.tenant_id', true) AS value`,
    );
    expect(leftover.rows[0]?.value).toBe('');
    await expect(
      db.app.query(`SELECT current_setting('app.tenant_id', true)::uuid`),
    ).rejects.toMatchObject({ code: '22P02' });
  });

  it('sign-in on mc_auth after an earlier transaction sees only the user’s own active memberships', async () => {
    const pidBefore = await backendPid(db.auth);

    const signIn = await inTx(db.auth, { 'app.user_id': userId }, (c) =>
      c.query<{ tenant_id: string; name: string }>(
        `SELECT m.tenant_id, t.name FROM app.memberships m JOIN app.tenants t ON t.id = m.tenant_id`,
      ),
    );
    expect(signIn.rows).toEqual([{ tenant_id: tenantA, name: 'Tenant A' }]);

    const afterwards = await db.auth.query('SELECT id FROM app.memberships');
    expect(afterwards.rows).toEqual([]);
    const tenantsAfterwards = await db.auth.query('SELECT id FROM app.tenants');
    expect(tenantsAfterwards.rows).toEqual([]);
    expect(await backendPid(db.auth)).toBe(pidBefore);
  });

  it('a tenant transaction never sees the other tenant’s rows', async () => {
    const rowsB = await inTx(db.app, { 'app.tenant_id': tenantB }, (c) =>
      c.query('SELECT id FROM app.memberships WHERE id = $1', [adminMembershipA]),
    );
    expect(rowsB.rows).toEqual([]);
  });
});

describe('Item 2: CHECK constraints with nullable columns (D-044)', () => {
  it('the corrected payer CHECK rejects a payer that is neither owner nor operator when operator is NULL', async () => {
    const owner = randomUUID();
    const other = randomUUID();
    const operator = randomUUID();

    await inTx(db.owner, {}, async (c) => {
      await c.query(`
        CREATE TEMP TABLE payer_naive (
          customer_id uuid NOT NULL, operator_customer_id uuid, paying_customer_id uuid NOT NULL,
          CHECK (paying_customer_id = customer_id OR paying_customer_id = operator_customer_id)
        ) ON COMMIT DROP`);
      await c.query(`
        CREATE TEMP TABLE payer_fixed (
          customer_id uuid NOT NULL, operator_customer_id uuid, paying_customer_id uuid NOT NULL,
          CHECK (paying_customer_id = customer_id
                 OR (operator_customer_id IS NOT NULL AND paying_customer_id = operator_customer_id))
        ) ON COMMIT DROP`);

      // The original form evaluates to NULL and silently accepts the bad row.
      const naive = await c.query('INSERT INTO payer_naive VALUES ($1, NULL, $2)', [owner, other]);
      expect(naive.rowCount).toBe(1);

      const rejects = async (values: unknown[]): Promise<void> => {
        await c.query('SAVEPOINT s');
        await expect(
          c.query('INSERT INTO payer_fixed VALUES ($1, $2, $3)', values),
        ).rejects.toMatchObject({ code: '23514' });
        await c.query('ROLLBACK TO SAVEPOINT s');
      };

      await rejects([owner, null, other]);
      await rejects([owner, operator, other]);
      await c.query('INSERT INTO payer_fixed VALUES ($1, NULL, $1)', [owner]);
      await c.query('INSERT INTO payer_fixed VALUES ($1, $2, $2)', [owner, operator]);
    });
  });

  it('M1 CHECKs reject rows with missing or extra nullable links', async () => {
    // Staff with a distributor, and a distributor membership without one.
    await expect(
      inTx(db.app, { 'app.tenant_id': tenantA }, (c) =>
        c.query(
          `INSERT INTO app.memberships (tenant_id, display_name, contact_email, kind, distributor_id)
           VALUES ($1, 'X', 'x@example.test', 'staff', $2)`,
          [tenantA, randomUUID()],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      inTx(db.app, { 'app.tenant_id': tenantA }, (c) =>
        c.query(
          `INSERT INTO app.memberships (tenant_id, display_name, contact_email, kind)
           VALUES ($1, 'X', 'x@example.test', 'distributor')`,
          [tenantA],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514' });

    // 'customer' memberships arrive in M2 (D-062).
    await expect(
      inTx(db.app, { 'app.tenant_id': tenantA }, (c) =>
        c.query(
          `INSERT INTO app.memberships (tenant_id, display_name, contact_email, kind)
           VALUES ($1, 'X', 'x@example.test', 'customer')`,
          [tenantA],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514' });

    // An active membership needs a user. mc_app cannot even set status on insert, so the
    // CHECK itself is tested as the table owner.
    await expect(
      inTx(db.owner, { 'app.tenant_id': tenantA }, (c) =>
        c.query(
          `INSERT INTO app.memberships (tenant_id, display_name, contact_email, kind, status)
           VALUES ($1, 'X', 'x@example.test', 'staff', 'active')`,
          [tenantA],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514' });

    // An invitation cannot be both accepted and cancelled.
    await expect(
      inTx(db.owner, { 'app.tenant_id': tenantA }, (c) =>
        c.query(
          `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at,
                                        accepted_at, cancelled_at)
           VALUES ($1, $2, 'x@example.test', $3, now() + interval '1 day', now(), now())`,
          [tenantA, adminMembershipA, hash(randomBytes(32))],
        ),
      ),
    ).rejects.toMatchObject({ code: '23514' });

    // Session idle limit is a positive number of seconds.
    await expect(
      inTx(db.auth, {}, async (c) => {
        const device = randomUUID();
        await c.query(
          `INSERT INTO app.user_devices (id, user_id, device_token_hash) VALUES ($1, $2, $3)`,
          [device, userId, hash(randomBytes(32))],
        );
        return c.query(
          `INSERT INTO app.sessions (token_hash, user_id, device_id, idle_limit_seconds,
                                     absolute_expires_at)
           VALUES ($1, $2, $3, 0, now() + interval '1 day')`,
          [hash(randomBytes(32)), userId, device],
        );
      }),
    ).rejects.toMatchObject({ code: '23514' });

    // An inserter can never create a sent row: since D-069 the column grant refuses sent_at
    // (42501) before the CHECK is reached.
    await expect(
      inTx(db.app, {}, (c) =>
        c.query(
          `INSERT INTO app.auth_email_outbox (kind, to_email, payload_enc, sent_at)
           VALUES ('invitation', 'x@example.test', '\\x01', now())`,
        ),
      ),
    ).rejects.toMatchObject({ code: '42501' });
    // The CHECK itself: mc_auth cannot mark a row sent while its payload is still there.
    await expect(
      inTx(db.auth, {}, async (c) => {
        const id = randomUUID();
        await c.query(
          `INSERT INTO app.auth_email_outbox (id, kind, to_email, payload_enc, payload_key_id,
                                              token_expires_at)
           VALUES ($1, 'password_reset', 'x@example.test', '\\x01', 'k1', now() + interval '1 hour')`,
          [id],
        );
        return c.query('UPDATE app.auth_email_outbox SET sent_at = now() WHERE id = $1', [id]);
      }),
    ).rejects.toMatchObject({ code: '23514' });
  });
});

describe('Item 4: outbox dispatcher role (D-046)', () => {
  const eventA = randomUUID();
  const eventB = randomUUID();

  beforeAll(async () => {
    for (const [tenantId, eventId] of [
      [tenantA, eventA],
      [tenantB, eventB],
    ] as const) {
      await inTx(db.app, { 'app.tenant_id': tenantId }, (c) =>
        c.query(
          `INSERT INTO app.outbox_events (id, tenant_id, type, payload)
           VALUES ($1, $2, 'test.event', '{"secret": "payload"}')`,
          [eventId, tenantId],
        ),
      );
    }
  });

  it('sees new events of every tenant without a tenant setting, but never the payload', async () => {
    const { rows } = await db.dispatch.query<{ id: string; tenant_id: string }>(
      'SELECT id, tenant_id FROM app.outbox_events WHERE id = ANY($1) ORDER BY tenant_id',
      [[eventA, eventB]],
    );
    expect(rows).toHaveLength(2);
    expect(new Set(rows.map((r) => r.tenant_id))).toEqual(new Set([tenantA, tenantB]));

    await expect(
      db.dispatch.query('SELECT payload FROM app.outbox_events WHERE id = $1', [eventA]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('can update processed_at and attempts only, and cannot insert or delete', async () => {
    const marked = await db.dispatch.query(
      'UPDATE app.outbox_events SET processed_at = now(), attempts = attempts + 1 WHERE id = $1',
      [eventA],
    );
    expect(marked.rowCount).toBe(1);

    await expect(
      db.dispatch.query(`UPDATE app.outbox_events SET type = 'changed' WHERE id = $1`, [eventA]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      db.dispatch.query('DELETE FROM app.outbox_events WHERE id = $1', [eventA]),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      db.dispatch.query(
        `INSERT INTO app.outbox_events (tenant_id, type, payload) VALUES ($1, 'x', '{}')`,
        [tenantA],
      ),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('mc_app in tenant A does not see tenant B’s event', async () => {
    const { rows } = await inTx(db.app, { 'app.tenant_id': tenantA }, (c) =>
      c.query('SELECT id FROM app.outbox_events WHERE id = $1', [eventB]),
    );
    expect(rows).toEqual([]);
  });
});

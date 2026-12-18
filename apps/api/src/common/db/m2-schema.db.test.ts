import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { testDatabaseUrl, testPools } from './testing/test-databases.js';

// M2-2 (D-077, architecture 3.4 to 3.6, 3.11, 3.12): the M2 migration against real PostgreSQL.
// Row-level security on every new table, the default data for existing tenants, AC-001's
// serial rule, the customer membership kind, and the four corrections of the reviewed SQL:
// (1) site of the owner or the operator, (2) history sites belong to their customers,
// (3) add-only history grants, (4) QR functions writing both QR tables, one call per machine.

const db = testPools();
// Eight separate connections for the QR race.
const race = new pg.Pool({ connectionString: testDatabaseUrl('app'), max: 8 });

afterAll(async () => {
  await race.end();
  await Promise.all(Object.values(db).map((p) => p.end()));
});

type Client = pg.PoolClient;

/** One mc_app transaction in a tenant; rolled back on error. */
async function inTenant<T>(
  tenant: string,
  fn: (c: Client) => Promise<T>,
  pool = db.app,
): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenant]);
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

const sha = () => createHash('sha256').update(randomBytes(32)).digest();

interface World {
  tenant: string;
  manufacturer: string;
  model: string;
  owner: string;
  operator: string;
  third: string;
  ownerSite: string;
  operatorSite: string;
  thirdSite: string;
}

/** A tenant with a manufacturer, a model, three customers and a site for each. */
async function world(): Promise<World> {
  const tenant = randomUUID();
  await db.platform.query('INSERT INTO app.tenants (id, name) VALUES ($1, $2)', [
    tenant,
    `M2 ${tenant.slice(0, 8)}`,
  ]);
  return inTenant(tenant, async (c) => {
    const id = () => randomUUID();
    const w = {
      tenant,
      manufacturer: id(),
      model: id(),
      owner: id(),
      operator: id(),
      third: id(),
      ownerSite: id(),
      operatorSite: id(),
      thirdSite: id(),
    };
    await c.query(`INSERT INTO app.manufacturers (id, tenant_id, name) VALUES ($1, $2, 'Maker')`, [
      w.manufacturer,
      tenant,
    ]);
    await c.query(
      `INSERT INTO app.product_models (id, tenant_id, manufacturer_id, model) VALUES ($1, $2, $3, 'PX-200')`,
      [w.model, tenant, w.manufacturer],
    );
    for (const [customer, site] of [
      [w.owner, w.ownerSite],
      [w.operator, w.operatorSite],
      [w.third, w.thirdSite],
    ] as const) {
      await c.query(
        `INSERT INTO app.customers (id, tenant_id, legal_name, display_name) VALUES ($1, $2, 'Customer', 'Customer')`,
        [customer, tenant],
      );
      await c.query(
        `INSERT INTO app.customer_sites (id, tenant_id, customer_id, name) VALUES ($1, $2, $3, 'Site')`,
        [site, tenant, customer],
      );
    }
    return w;
  });
}

interface MachineInput {
  serial?: string | null;
  operator?: string | null;
  paying?: string;
  site?: string;
  siteCustomer?: string;
  approval?: string;
}

async function machine(w: World, m: MachineInput = {}, c?: Client): Promise<string> {
  const id = randomUUID();
  const serial = m.serial === undefined ? `SN-${randomUUID().slice(0, 8)}` : m.serial;
  const run = (client: Client) =>
    client.query(
      `INSERT INTO app.machines (id, tenant_id, manufacturer_id, model_id, serial_raw, serial_norm,
         serial_missing_reason, customer_id, operator_customer_id, paying_customer_id, site_id,
         site_customer_id, approval_status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      [
        id,
        w.tenant,
        w.manufacturer,
        w.model,
        serial,
        serial === null ? null : serial.replace(/\s/g, '').toUpperCase(),
        serial === null ? 'Plate missing' : null,
        w.owner,
        m.operator ?? null,
        m.paying ?? w.owner,
        m.site ?? w.ownerSite,
        m.siteCustomer ?? w.owner,
        m.approval ?? 'approved',
      ],
    );
  if (c) await run(c);
  else await inTenant(w.tenant, run);
  return id;
}

const M2_TABLES = [
  'customers',
  'customer_sites',
  'contacts',
  'customer_relationships',
  'external_id_map',
  'membership_sites',
  'files',
  'product_models',
  'components',
  'reading_parameters',
  'machines',
  'machine_configuration',
  'machine_components',
  'machine_distributor_links',
  'machine_ownership_history',
  'machine_readings',
  'machine_activity_events',
  'machine_qr_tokens',
  'qr_lookup',
  'attachments',
  'import_batches',
  'import_row_errors',
];

describe('M2-2: row-level security and grants on every new table (architecture 3.1, 3.11)', () => {
  it('every new table has RLS enabled and forced; all but qr_lookup have the standard policy', async () => {
    const { rows } = await db.owner.query<{
      relname: string;
      enabled: boolean;
      forced: boolean;
      standard: boolean;
    }>(
      `SELECT c.relname, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
              EXISTS (SELECT 1 FROM pg_policies p WHERE p.schemaname = 'app' AND p.tablename = c.relname
                      AND p.policyname = 'tenant_isolation'
                      AND p.roles @> ARRAY['mc_app', 'mc_owner']::name[]) AS standard
       FROM pg_class c WHERE c.relnamespace = 'app'::regnamespace AND c.relname = ANY($1)
       ORDER BY c.relname`,
      [M2_TABLES],
    );
    expect(rows).toHaveLength(M2_TABLES.length);
    for (const r of rows) {
      expect({ table: r.relname, enabled: r.enabled, forced: r.forced }).toEqual({
        table: r.relname,
        enabled: true,
        forced: true,
      });
      expect(r.standard, r.relname).toBe(r.relname !== 'qr_lookup');
    }
  });

  it('mc_app has no privilege on qr_lookup and only reads machine_qr_tokens', async () => {
    const { rows } = await db.owner.query<{
      any: boolean;
      select: boolean;
      insert: boolean;
      update: boolean;
    }>(
      `SELECT has_table_privilege('mc_app', 'app.qr_lookup', 'SELECT, INSERT, UPDATE, DELETE') AS any,
              has_table_privilege('mc_app', 'app.machine_qr_tokens', 'SELECT') AS select,
              has_any_column_privilege('mc_app', 'app.machine_qr_tokens', 'INSERT') AS insert,
              has_any_column_privilege('mc_app', 'app.machine_qr_tokens', 'UPDATE') AS update`,
    );
    expect(rows[0]).toEqual({ any: false, select: true, insert: false, update: false });
  });
});

describe('M2-2: data for existing tenants (D-045, D-057)', () => {
  it('each tenant that existed before the migration has its own-brand manufacturer and operating hours', async () => {
    // Tenants created before 20261218100000_m2_machine_passport finished (none on a fresh CI
    // database, where the check is then empty; many locally). Later tenants get both from the
    // create-tenant transaction (M2-3).
    const { rows: before } = await db.owner.query<{ id: string }>(
      `SELECT t.id::text AS id FROM app.tenants t
       WHERE t.created_at < (SELECT finished_at FROM public._prisma_migrations
                             WHERE migration_name = '20261218100000_m2_machine_passport')
       ORDER BY t.created_at DESC LIMIT 50`,
    );
    for (const { id } of before) {
      const rows = await inTenant(
        id,
        (c) =>
          c.query<{ brands: number; hours: number }>(
            `SELECT (SELECT count(*)::int FROM app.manufacturers WHERE is_own_brand) AS brands,
                    (SELECT count(*)::int FROM app.reading_parameters
                     WHERE code = 'operating_hours' AND model_id IS NULL AND increasing) AS hours`,
          ),
        db.owner,
      );
      expect(rows.rows[0], id).toEqual({ brands: 1, hours: 1 });
    }
  });

  it('mc_platform may insert only the operating-hours parameter of a tenant', async () => {
    const tenant = randomUUID();
    await db.platform.query('INSERT INTO app.tenants (id, name) VALUES ($1, $2)', [
      tenant,
      'Hours tenant',
    ]);
    await db.platform.query(
      `INSERT INTO app.reading_parameters (tenant_id, code, name, unit, increasing) VALUES ($1, 'operating_hours', 'Operating hours', 'h', true)`,
      [tenant],
    );
    await expect(
      db.platform.query(
        `INSERT INTO app.reading_parameters (tenant_id, code, name, unit) VALUES ($1, 'temperature', 'Temperature', 'C')`,
        [tenant],
      ),
    ).rejects.toThrow(/row-level security/);
  });
});

describe('AC-001 (schema): serial unique per manufacturer within a tenant, written normalised', () => {
  it('same serial refused in one tenant, accepted in another; the normalised form is enforced', async () => {
    const a = await world();
    const b = await world();
    await machine(a, { serial: 'px200 23 0041' });
    await expect(machine(a, { serial: 'PX20023 0041' })).rejects.toThrow(/machines_serial/);
    await machine(b, { serial: 'px200 23 0041' });
    await machine(a, { serial: null });
    await expect(
      inTenant(a.tenant, (c) =>
        c.query(
          `INSERT INTO app.machines (tenant_id, manufacturer_id, model_id, serial_raw, serial_norm,
             customer_id, paying_customer_id, site_id, site_customer_id, approval_status)
           VALUES ($1, $2, $3, 'ab 12', 'ab 12', $4, $4, $5, $4, 'approved')`,
          [a.tenant, a.manufacturer, a.model, a.owner, a.ownerSite],
        ),
      ),
    ).rejects.toThrow(/check constraint/);
  });
});

describe('M2-2: customer memberships (D-062, D-077)', () => {
  it('a customer membership needs its customer and no distributor; roles must fit the kind', async () => {
    const w = await world();
    const ok = randomUUID();
    await inTenant(w.tenant, (c) =>
      c.query(
        `INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, kind, customer_id)
         VALUES ($1, $2, 'Cust', $3, 'customer', $4)`,
        [ok, w.tenant, `c-${ok}@example.test`, w.owner],
      ),
    );
    await inTenant(w.tenant, (c) =>
      c.query(
        `INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role) VALUES ($1, $2, 'customer', 'customer_admin')`,
        [w.tenant, ok],
      ),
    );
    await expect(
      inTenant(w.tenant, (c) =>
        c.query(
          `INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role) VALUES ($1, $2, 'customer', 'engineer')`,
          [w.tenant, ok],
        ),
      ),
    ).rejects.toThrow(/membership_roles_role_fits_kind/);
    await expect(
      inTenant(w.tenant, (c) =>
        c.query(
          `INSERT INTO app.memberships (tenant_id, display_name, contact_email, kind) VALUES ($1, 'Cust', $2, 'customer')`,
          [w.tenant, `c-${randomUUID()}@example.test`],
        ),
      ),
    ).rejects.toThrow(/memberships_kind_link/);
    // A site limit must name a site of the membership's own customer.
    await expect(
      inTenant(w.tenant, (c) =>
        c.query(
          `INSERT INTO app.membership_sites (tenant_id, membership_id, customer_id, site_id) VALUES ($1, $2, $3, $4)`,
          [w.tenant, ok, w.owner, w.thirdSite],
        ),
      ),
    ).rejects.toThrow(/foreign key/);
  });
});

describe('correction 1 (Q-M2-3): the machine’s site belongs to its owner or its operator', () => {
  it('owner’s site, operator’s site, never a third customer’s', async () => {
    const w = await world();
    await machine(w);
    await machine(w, { operator: w.operator, site: w.operatorSite, siteCustomer: w.operator });
    await expect(machine(w, { site: w.thirdSite, siteCustomer: w.third })).rejects.toThrow(
      /check constraint/,
    );
    // The site must really belong to the customer named with it.
    await expect(machine(w, { site: w.operatorSite, siteCustomer: w.owner })).rejects.toThrow(
      /foreign key/,
    );
    // An operator's site needs the operator to be set.
    await expect(machine(w, { site: w.operatorSite, siteCustomer: w.operator })).rejects.toThrow(
      /check constraint/,
    );
  });

  it('removing the operator is refused unless the site and paying customer move in the same statement', async () => {
    const w = await world();
    const id = await machine(w, {
      operator: w.operator,
      paying: w.operator,
      site: w.operatorSite,
      siteCustomer: w.operator,
    });
    await expect(
      inTenant(w.tenant, (c) =>
        c.query('UPDATE app.machines SET operator_customer_id = NULL WHERE id = $1', [id]),
      ),
    ).rejects.toThrow(/check constraint/);
    await inTenant(w.tenant, (c) =>
      c.query(
        `UPDATE app.machines SET operator_customer_id = NULL, paying_customer_id = customer_id,
           site_id = $2, site_customer_id = customer_id WHERE id = $1`,
        [id, w.ownerSite],
      ),
    );
  });
});

describe('correction 2: history sites belong to their from/to customers', () => {
  it('a site of another customer, or a site without its customer, is refused', async () => {
    const w = await world();
    const id = await machine(w);
    const insert = (from: [string | null, string | null], to: [string | null, string | null]) =>
      inTenant(w.tenant, (c) =>
        c.query(
          `INSERT INTO app.machine_ownership_history (tenant_id, machine_id, kind, from_customer_id, from_site_id,
             to_customer_id, to_site_id, effective_at, applied_at, reason)
           VALUES ($1, $2, 'owner', $3, $4, $5, $6, now(), now(), 'Sold')`,
          [w.tenant, id, from[0], from[1], to[0], to[1]],
        ),
      );
    await insert([w.owner, w.ownerSite], [w.third, w.thirdSite]);
    await expect(insert([w.owner, w.thirdSite], [w.third, w.thirdSite])).rejects.toThrow(
      /foreign key/,
    );
    await expect(insert([w.owner, w.ownerSite], [w.third, w.ownerSite])).rejects.toThrow(
      /foreign key/,
    );
    await expect(insert([null, w.ownerSite], [w.third, w.thirdSite])).rejects.toThrow(
      /check constraint/,
    );
  });
});

describe('correction 3: history is add-only for mc_app', () => {
  it('status columns change; facts never change; nothing is deleted', async () => {
    const w = await world();
    const id = await machine(w);
    const rows = await inTenant(w.tenant, async (c) => {
      const param = await c.query<{ id: string }>(
        `INSERT INTO app.reading_parameters (tenant_id, code, name, unit, increasing) VALUES ($1, 'hours', 'Hours', 'h', true) RETURNING id`,
        [w.tenant],
      );
      const event = await c.query<{ id: string }>(
        `INSERT INTO app.machine_activity_events (tenant_id, machine_id, kind, source_type, observed_at, actor_kind, summary)
         VALUES ($1, $2, 'machine.registered', 'manual', now(), 'system', 'Registered') RETURNING id`,
        [w.tenant, id],
      );
      const reading = await c.query<{ id: string }>(
        `INSERT INTO app.machine_readings (tenant_id, machine_id, parameter_id, value, unit, source_type, observed_at, status)
         VALUES ($1, $2, $3, 100, 'h', 'manual', now(), 'pending_review') RETURNING id`,
        [w.tenant, id, param.rows[0]?.id],
      );
      return { event: event.rows[0]?.id, reading: reading.rows[0]?.id };
    });
    const tryIt = (sql: string, params: unknown[]) =>
      inTenant(w.tenant, (c) => c.query(sql, params));
    // Allowed: status columns.
    await tryIt('UPDATE app.machine_activity_events SET customer_visible = true WHERE id = $1', [
      rows.event,
    ]);
    await tryIt(
      `UPDATE app.machine_readings SET status = 'accepted', reviewed_at = now(), reviewed_by = gen_random_uuid() WHERE id = $1`,
      [rows.reading],
    );
    // Refused: facts and deletes.
    for (const [sql, params] of [
      [
        'UPDATE app.machine_activity_events SET summary = $2 WHERE id = $1',
        [rows.event, 'Rewritten'],
      ],
      ['UPDATE app.machine_readings SET value = 1 WHERE id = $1', [rows.reading]],
      ['UPDATE app.machine_readings SET observed_at = now() WHERE id = $1', [rows.reading]],
      ['DELETE FROM app.machine_activity_events WHERE id = $1', [rows.event]],
      ['DELETE FROM app.machine_readings WHERE id = $1', [rows.reading]],
      [
        'UPDATE app.machine_ownership_history SET to_customer_id = NULL WHERE machine_id = $1',
        [id],
      ],
      [
        'UPDATE app.machine_distributor_links SET distributor_id = NULL WHERE machine_id = $1',
        [id],
      ],
      ['UPDATE app.attachments SET file_id = NULL WHERE machine_id = $1', [id]],
      ['DELETE FROM app.attachments WHERE machine_id = $1', [id]],
    ] as const) {
      await expect(tryIt(sql, [...params]), sql).rejects.toThrow(/permission denied/);
    }
  });
});

describe('correction 4: QR functions write machine_qr_tokens and qr_lookup together', () => {
  async function qrState(w: World, machineId: string) {
    return inTenant(w.tenant, async (c) => {
      const tokens = await c.query<{
        token_hash: Buffer;
        revoked_at: Date | null;
        revoked_reason: string | null;
      }>(
        'SELECT token_hash, revoked_at, revoked_reason FROM app.machine_qr_tokens WHERE machine_id = $1',
        [machineId],
      );
      return tokens.rows;
    });
  }
  const resolve = async (hash: Buffer) =>
    (
      await db.app.query<{ tenant_id: string; machine_id: string }>(
        'SELECT * FROM app.qr_resolve($1)',
        [hash],
      )
    ).rows;

  it('mc_app cannot write either table itself', async () => {
    const w = await world();
    const id = await machine(w);
    await expect(
      inTenant(w.tenant, (c) =>
        c.query(
          `INSERT INTO app.machine_qr_tokens (tenant_id, machine_id, token_hash, hint) VALUES ($1, $2, $3, 'abcd')`,
          [w.tenant, id, sha()],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(
      inTenant(w.tenant, (c) =>
        c.query(
          'INSERT INTO app.qr_lookup (token_hash, tenant_id, machine_id) VALUES ($1, $2, $3)',
          [sha(), w.tenant, id],
        ),
      ),
    ).rejects.toThrow(/permission denied/);
  });

  it('register, replace and remove keep both tables in agreement', async () => {
    const w = await world();
    const id = await machine(w);
    const first = sha();
    const second = sha();
    await inTenant(w.tenant, (c) =>
      c.query(`SELECT app.qr_register($1, $2, 'AbC1', NULL)`, [id, first]),
    );
    expect(await resolve(first)).toEqual([{ tenant_id: w.tenant, machine_id: id }]);
    await inTenant(w.tenant, (c) =>
      c.query(`SELECT app.qr_register($1, $2, 'XyZ2', 'Label damaged')`, [id, second]),
    );
    expect(await resolve(first)).toEqual([]);
    expect(await resolve(second)).toEqual([{ tenant_id: w.tenant, machine_id: id }]);
    const after = await qrState(w, id);
    expect(after.filter((t) => t.revoked_at === null).map((t) => t.token_hash)).toEqual([second]);
    expect(after.find((t) => t.token_hash.equals(first))?.revoked_reason).toBe('Label damaged');
    await expect(
      inTenant(w.tenant, (c) => c.query(`SELECT app.qr_remove($1, '  ')`, [id])),
    ).rejects.toMatchObject({ code: '22023' });
    await inTenant(w.tenant, (c) => c.query(`SELECT app.qr_remove($1, 'Machine scrapped')`, [id]));
    expect(await resolve(second)).toEqual([]);
    expect((await qrState(w, id)).every((t) => t.revoked_at !== null)).toBe(true);
  });

  it('another tenant’s machine is "not found"; no tenant set is refused', async () => {
    const a = await world();
    const b = await world();
    const id = await machine(b);
    await expect(
      inTenant(a.tenant, (c) =>
        c.query(`SELECT app.qr_register($1, $2, 'AbC1', NULL)`, [id, sha()]),
      ),
    ).rejects.toMatchObject({ code: 'P0002' });
    await expect(
      db.app.query(`SELECT app.qr_register($1, $2, 'AbC1', NULL)`, [id, sha()]),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('eight replacements at the same moment leave one active token, the one in qr_lookup', async () => {
    const w = await world();
    const id = await machine(w);
    const hashes = Array.from({ length: 8 }, () => sha());
    const results = await Promise.allSettled(
      hashes.map((hash, i) =>
        inTenant(
          w.tenant,
          (c) => c.query(`SELECT app.qr_register($1, $2, $3, 'Replaced')`, [id, hash, `Tk${i}a`]),
          race,
        ),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(8).fill('fulfilled'));
    const tokens = await qrState(w, id);
    expect(tokens).toHaveLength(8);
    const active = tokens.filter((t) => t.revoked_at === null);
    expect(active).toHaveLength(1);
    const lookup = await Promise.all(hashes.map(resolve));
    const resolving = hashes.filter((_, i) => (lookup[i] ?? []).length === 1);
    expect(resolving).toHaveLength(1);
    expect(resolving[0]?.equals(active[0]?.token_hash ?? Buffer.alloc(0))).toBe(true);
  });
});

describe('public_machine_card (D-040)', () => {
  it('only for an approved machine of an active tenant, and only tenant, phone, logo and model', async () => {
    const w = await world();
    const approved = await machine(w);
    const pending = await machine(w, { approval: 'pending' });
    const [ha, hp] = [sha(), sha()];
    await inTenant(w.tenant, async (c) => {
      await c.query(`SELECT app.qr_register($1, $2, 'AbC1', NULL)`, [approved, ha]);
      await c.query(`SELECT app.qr_register($1, $2, 'AbC2', NULL)`, [pending, hp]);
    });
    const card = await db.app.query('SELECT * FROM app.public_machine_card($1)', [ha]);
    expect(card.rows).toEqual([
      {
        tenant_name: `M2 ${w.tenant.slice(0, 8)}`,
        service_phone: null,
        logo_storage_key: null,
        model_name: 'PX-200',
      },
    ]);
    expect((await db.app.query('SELECT * FROM app.public_machine_card($1)', [hp])).rows).toEqual(
      [],
    );
    await db.platform.query(`UPDATE app.tenants SET status = 'suspended' WHERE id = $1`, [
      w.tenant,
    ]);
    expect((await db.app.query('SELECT * FROM app.public_machine_card($1)', [ha])).rows).toEqual(
      [],
    );
  });
});

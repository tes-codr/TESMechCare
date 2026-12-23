import { afterAll, describe, expect, it } from 'vitest';
import { testPools } from './testing/test-databases.js';

// Function privileges (D-054, D-060): new functions are never executable by PUBLIC, and
// every SECURITY DEFINER function in the database is on the allow-list below.

const db = testPools();

afterAll(async () => {
  await Promise.all(Object.values(db).map((p) => p.end()));
});

/** Every SECURITY DEFINER function allowed in the database, with owner, search_path and grantees. */
const SECURITY_DEFINER_ALLOW_LIST = [
  {
    schema: 'app',
    signature: 'accept_invitation(p_token_hash bytea, p_user_id uuid)',
    owner: 'mc_lookup',
    config: ['search_path=pg_catalog, app, pg_temp'],
    grantees: ['mc_auth', 'mc_lookup'],
  },
  {
    // M1-8 (D-072): tenant name, invited email and whether the link can be used.
    schema: 'app',
    signature: 'invitation_details(p_token_hash bytea)',
    owner: 'mc_lookup',
    config: ['search_path=pg_catalog, app, pg_temp'],
    grantees: ['mc_auth', 'mc_lookup'],
  },
  {
    // M1-10: the only way to invite (or re-invite) a tenant's first admin.
    schema: 'app',
    signature:
      'platform_invite_first_admin(p_tenant_id uuid, p_display_name text, p_email text, p_contact_phone text, p_token_hash bytea, p_expires_at timestamp with time zone)',
    owner: 'mc_lookup',
    config: ['search_path=pg_catalog, app, pg_temp'],
    grantees: ['mc_lookup', 'mc_platform'],
  },
  {
    schema: 'app',
    signature: 'platform_read_tenant_audit(p_tenant_id uuid, p_reason text, p_limit integer)',
    owner: 'mc_lookup',
    config: ['search_path=pg_catalog, app, pg_temp'],
    grantees: ['mc_lookup', 'mc_platform'],
  },
  {
    // M2 (D-077): the public card for an anonymous QR scan.
    schema: 'app',
    signature: 'public_machine_card(p_token_hash bytea)',
    owner: 'mc_lookup',
    config: ['search_path=pg_catalog, app, pg_temp'],
    grantees: ['mc_app', 'mc_lookup'],
  },
  {
    schema: 'app',
    signature: 'qr_register(p_machine_id uuid, p_token_hash bytea, p_hint text, p_reason text)',
    owner: 'mc_lookup',
    config: ['search_path=pg_catalog, app, pg_temp'],
    grantees: ['mc_app', 'mc_lookup'],
  },
  {
    schema: 'app',
    signature: 'qr_remove(p_machine_id uuid, p_reason text)',
    owner: 'mc_lookup',
    config: ['search_path=pg_catalog, app, pg_temp'],
    grantees: ['mc_app', 'mc_lookup'],
  },
  {
    schema: 'app',
    signature: 'qr_resolve(p_token_hash bytea)',
    owner: 'mc_lookup',
    config: ['search_path=pg_catalog, app, pg_temp'],
    grantees: ['mc_app', 'mc_lookup'],
  },
  {
    schema: 'app',
    signature: 'resolve_invitation(p_token_hash bytea)',
    owner: 'mc_lookup',
    config: ['search_path=pg_catalog, app, pg_temp'],
    grantees: ['mc_auth', 'mc_lookup'],
  },
];

describe('schema ownership', () => {
  it('mc_owner owns schema app (CREATE SCHEMA IF NOT EXISTS ignores AUTHORIZATION when it exists)', async () => {
    const { rows } = await db.owner.query<{ owner: string }>(
      `SELECT pg_get_userbyid(nspowner) AS owner FROM pg_namespace WHERE nspname = 'app'`,
    );
    expect(rows).toEqual([{ owner: 'mc_owner' }]);
  });

  it('mc_lookup no longer has the temporary CREATE right on schema app', async () => {
    const { rows } = await db.owner.query<{ can_create: boolean; usage: boolean }>(
      `SELECT has_schema_privilege('mc_lookup', 'app', 'CREATE') AS can_create,
              has_schema_privilege('mc_lookup', 'app', 'USAGE') AS usage`,
    );
    expect(rows).toEqual([{ can_create: false, usage: true }]);
  });
});

describe("Prisma's history table and schema public (D-063)", () => {
  const roles = ['mc_app', 'mc_auth', 'mc_platform', 'mc_dispatch', 'mc_lookup'];

  it('_prisma_migrations is in public and owned by mc_owner', async () => {
    const { rows } = await db.owner.query<{ name: string; owner: string }>(
      `SELECT n.nspname || '.' || c.relname AS name, pg_get_userbyid(c.relowner) AS owner
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relname = '_prisma_migrations'`,
    );
    expect(rows).toEqual([{ name: 'public._prisma_migrations', owner: 'mc_owner' }]);
  });

  it.each(roles)(
    '%s has no access to _prisma_migrations and cannot create in public',
    async (role) => {
      const { rows } = await db.owner.query<{ privileges: string[]; create: boolean }>(
        `SELECT array(SELECT p FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) p
                    WHERE has_table_privilege($1, 'public._prisma_migrations', p))::text[] AS privileges,
              has_schema_privilege($1, 'public', 'CREATE') AS create`,
        [role],
      );
      expect(rows).toEqual([{ privileges: [], create: false }]);
    },
  );
});

describe('function privileges', () => {
  it('a new function created by mc_owner cannot be run by mc_app or PUBLIC', async () => {
    const client = await db.owner.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `CREATE FUNCTION app.m1_2_privilege_probe() RETURNS integer LANGUAGE sql AS 'SELECT 1'`,
      );
      const { rows } = await client.query<{ app_can_run: boolean; public_grantees: number }>(`
        SELECT has_function_privilege('mc_app', 'app.m1_2_privilege_probe()', 'EXECUTE') AS app_can_run,
               (SELECT count(*)::int FROM pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                WHERE p.oid = 'app.m1_2_privilege_probe()'::regprocedure AND a.grantee = 0) AS public_grantees`);
      expect(rows[0]).toEqual({ app_can_run: false, public_grantees: 0 });
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
  });

  it.each(['mc_owner', 'mc_lookup'])(
    'the global default for functions of %s has no PUBLIC EXECUTE',
    async (role) => {
      const { rows } = await db.owner.query<{ namespace: string; acl: string[] }>(
        `SELECT coalesce(n.nspname, '(global)') AS namespace, d.defaclacl::text[] AS acl
         FROM pg_default_acl d LEFT JOIN pg_namespace n ON n.oid = d.defaclnamespace
         WHERE pg_get_userbyid(d.defaclrole) = $1 AND d.defaclobjtype = 'f'`,
        [role],
      );
      const global = rows.find((r) => r.namespace === '(global)');
      expect(global).toBeDefined();
      expect(global?.acl.some((entry) => entry.startsWith('=X'))).toBe(false);
    },
  );

  it('every SECURITY DEFINER function is on the allow-list, with the expected owner, search_path and grantees', async () => {
    const { rows } = await db.owner.query<{
      schema: string;
      signature: string;
      owner: string;
      config: string[] | null;
      grantees: string[];
    }>(`
      SELECT n.nspname AS schema,
             p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS signature,
             pg_get_userbyid(p.proowner) AS owner,
             p.proconfig AS config,
             array(SELECT CASE WHEN a.grantee = 0 THEN 'PUBLIC' ELSE pg_get_userbyid(a.grantee) END
                   FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                   WHERE a.privilege_type = 'EXECUTE' ORDER BY 1)::text[] AS grantees
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE p.prosecdef
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND n.nspname NOT LIKE 'pg_toast%'
      ORDER BY 1, 2`);
    expect(rows).toEqual(SECURITY_DEFINER_ALLOW_LIST);
  });
});

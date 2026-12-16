import type pg from 'pg';

// A full picture of the database rules in schema "app": owners, policies, RLS flags, table,
// column, schema and default privileges, functions, triggers, constraints and indexes.
// Prisma's own history table is left out: it exists only where `migrate deploy` ran.

export const SNAPSHOT_SQL = `
  WITH rel AS (
    SELECT oid, relname, relkind, relowner, relrowsecurity, relforcerowsecurity, relacl
    FROM pg_class
    WHERE relnamespace = 'app'::regnamespace AND relname NOT LIKE '_prisma_migrations%'
  )
  SELECT jsonb_build_object(
    'schema', (SELECT jsonb_build_object('owner', pg_get_userbyid(nspowner), 'acl', nspacl::text[])
               FROM pg_namespace WHERE nspname = 'app'),
    'policies', (SELECT jsonb_agg(p ORDER BY p.tablename, p.policyname) FROM (
       SELECT tablename, policyname, permissive, roles::text[] AS roles, cmd, qual, with_check
       FROM pg_policies WHERE schemaname = 'app') p),
    'relations', (SELECT jsonb_agg(r ORDER BY r.relname) FROM (
       SELECT relname, relkind, pg_get_userbyid(relowner) AS owner, relrowsecurity,
              relforcerowsecurity, relacl::text[] AS acl
       FROM rel WHERE relkind IN ('r', 'p', 'v', 'm', 'S')) r),
    'columnAcls', (SELECT jsonb_agg(c ORDER BY c.rel, c.att) FROM (
       SELECT rel.relname AS rel, a.attname AS att, a.attacl::text[] AS acl
       FROM pg_attribute a JOIN rel ON rel.oid = a.attrelid WHERE a.attacl IS NOT NULL) c),
    'defaultAcls', (SELECT jsonb_agg(d ORDER BY d.role, d.ns, d.obj) FROM (
       SELECT pg_get_userbyid(defaclrole) AS role, defaclnamespace::regnamespace::text AS ns,
              defaclobjtype AS obj, defaclacl::text[] AS acl FROM pg_default_acl) d),
    'functions', (SELECT jsonb_agg(f ORDER BY f.sig) FROM (
       SELECT p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' AS sig,
              pg_get_userbyid(p.proowner) AS owner, p.prosecdef, p.proconfig,
              p.proacl::text[] AS acl, md5(p.prosrc) AS body
       FROM pg_proc p WHERE p.pronamespace = 'app'::regnamespace) f),
    'triggers', (SELECT jsonb_agg(t ORDER BY t.def) FROM (
       SELECT pg_get_triggerdef(oid) AS def FROM pg_trigger
       WHERE NOT tgisinternal AND tgrelid IN (SELECT oid FROM rel)) t),
    'constraints', (SELECT jsonb_agg(k ORDER BY k.rel, k.conname) FROM (
       SELECT conrelid::regclass::text AS rel, conname, pg_get_constraintdef(oid) AS def
       FROM pg_constraint
       WHERE connamespace = 'app'::regnamespace AND conrelid IN (SELECT oid FROM rel)) k),
    'indexes', (SELECT jsonb_agg(i ORDER BY i.indexname) FROM (
       SELECT indexname, indexdef FROM pg_indexes
       WHERE schemaname = 'app' AND tablename NOT LIKE '_prisma_migrations%') i)
  ) AS snapshot`;

export async function snapshot(client: pg.Pool | pg.PoolClient | pg.Client): Promise<unknown> {
  const { rows } = await client.query<{ snapshot: unknown }>(SNAPSHOT_SQL);
  return rows[0]?.snapshot;
}

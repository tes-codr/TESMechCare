-- M1-8: invitations and password reset (D-072). A new migration; the M1 migration is frozen
-- (D-062). Email change and the outbox clean-up moved to M6, with their SQL (D-072).

-- 1. A reset can be cancelled; one open reset per user, one open invitation per membership.
ALTER TABLE app.password_resets
  ADD COLUMN cancelled_at timestamptz,
  ADD CONSTRAINT password_resets_used_or_cancelled CHECK (num_nonnulls(used_at, cancelled_at) <= 1);
CREATE UNIQUE INDEX password_resets_one_open ON app.password_resets (user_id)
  WHERE used_at IS NULL AND cancelled_at IS NULL;

CREATE UNIQUE INDEX invitations_one_open ON app.invitations (tenant_id, membership_id)
  WHERE accepted_at IS NULL AND cancelled_at IS NULL;

-- 2. The invitation page shows the organisation's name before the person belongs to it, and
--    whether the link can still be used. mc_lookup reads only tenant id, name and status,
--    through one function that returns at most one row.
GRANT SELECT (id, name, status) ON app.tenants TO mc_lookup;
CREATE POLICY lookup_invitation_tenant ON app.tenants FOR SELECT TO mc_lookup USING (true);

CREATE FUNCTION app.invitation_details(p_token_hash bytea)
  RETURNS TABLE (tenant_name text, email app.citext, usable boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, pg_temp
  AS $$
    SELECT t.name, i.email,
           (i.expires_at > now() AND t.status = 'active' AND m.status = 'invited')
    FROM app.invitations i
    JOIN app.tenants t ON t.id = i.tenant_id
    JOIN app.memberships m ON m.tenant_id = i.tenant_id AND m.id = i.membership_id
    WHERE i.token_hash = p_token_hash AND i.accepted_at IS NULL AND i.cancelled_at IS NULL
    LIMIT 1
  $$;
-- Privileges are set before the hand-over (D-063).
REVOKE EXECUTE ON FUNCTION app.invitation_details(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.invitation_details(bytea) TO mc_auth;
GRANT CREATE ON SCHEMA app TO mc_lookup;
ALTER FUNCTION app.invitation_details(bytea) OWNER TO mc_lookup;
REVOKE CREATE ON SCHEMA app FROM mc_lookup;

-- 3. Memberships: a contact phone (never a sign-in name; mc_auth has no access), emails stored
--    lower-case and trimmed, and one membership per email in a tenant, whatever its status.
ALTER TABLE app.memberships ADD COLUMN contact_phone text
  CONSTRAINT memberships_contact_phone_format
  CHECK (contact_phone IS NULL OR contact_phone ~ '^\+[1-9][0-9]{7,14}$');
GRANT INSERT (contact_phone), UPDATE (contact_phone) ON app.memberships TO mc_app;
ALTER TABLE app.memberships ADD CONSTRAINT memberships_contact_email_clean
  CHECK (contact_email::text = lower(btrim(contact_email::text)));
CREATE UNIQUE INDEX memberships_one_per_email_per_tenant
  ON app.memberships (tenant_id, contact_email);

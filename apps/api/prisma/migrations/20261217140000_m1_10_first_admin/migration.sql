-- M1-10: the first tenant admin is invited only through platform_invite_first_admin (D-060).
-- New migration; runs after 20261217130000_m1_8_invitations_resets, as mc_owner, in one transaction.
-- The first tenant admin is invited only through one function.
DROP POLICY platform_first_admin ON app.memberships;
DROP POLICY platform_first_admin ON app.membership_roles;
DROP POLICY platform_first_admin ON app.invitations;
REVOKE INSERT ON app.memberships, app.membership_roles, app.invitations FROM mc_platform;

GRANT SELECT (display_name, contact_email, contact_phone, kind, created_at),
      INSERT (id, tenant_id, display_name, contact_email, contact_phone, kind, created_by),
      UPDATE (display_name, contact_email, contact_phone) ON app.memberships TO mc_lookup;
GRANT SELECT (tenant_id, membership_id, role),
      INSERT (tenant_id, membership_id, membership_kind, role) ON app.membership_roles TO mc_lookup;
GRANT INSERT (id, tenant_id, membership_id, email, token_hash, expires_at, created_by),
      UPDATE (cancelled_at) ON app.invitations TO mc_lookup;

CREATE POLICY lookup_first_admin_insert ON app.memberships FOR INSERT TO mc_lookup
  WITH CHECK (kind = 'staff' AND status = 'invited' AND user_id IS NULL);
CREATE POLICY lookup_first_admin_update ON app.memberships FOR UPDATE TO mc_lookup
  USING (status = 'invited' AND user_id IS NULL) WITH CHECK (status = 'invited' AND user_id IS NULL);
CREATE POLICY lookup_first_admin_read ON app.membership_roles FOR SELECT TO mc_lookup USING (true);
CREATE POLICY lookup_first_admin_insert ON app.membership_roles FOR INSERT TO mc_lookup
  WITH CHECK (role = 'tenant_admin' AND membership_kind = 'staff');
CREATE POLICY lookup_first_admin_insert ON app.invitations FOR INSERT TO mc_lookup
  WITH CHECK (accepted_at IS NULL AND cancelled_at IS NULL);
CREATE POLICY lookup_first_admin_cancel ON app.invitations FOR UPDATE TO mc_lookup
  USING (accepted_at IS NULL AND cancelled_at IS NULL) WITH CHECK (accepted_at IS NULL);

CREATE FUNCTION app.platform_invite_first_admin(
    p_tenant_id uuid, p_display_name text, p_email text, p_contact_phone text,
    p_token_hash bytea, p_expires_at timestamptz)
  RETURNS TABLE (membership_id uuid, invitation_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, app, pg_temp
  AS $$
  DECLARE
    v_admin uuid := app.app_user_id();
    v_membership uuid;
    v_invitation uuid := gen_random_uuid();
    v_resend boolean := false;
  BEGIN
    IF v_admin IS NULL OR NOT EXISTS (SELECT 1 FROM app.platform_admins pa WHERE pa.user_id = v_admin) THEN
      RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
    END IF;
    -- One call at a time for each tenant.
    PERFORM pg_advisory_xact_lock(hashtextextended('first_admin:' || p_tenant_id::text, 0));
    IF NOT EXISTS (SELECT 1 FROM app.tenants t WHERE t.id = p_tenant_id AND t.status = 'active') THEN
      RETURN;
    END IF;
    IF EXISTS (SELECT 1 FROM app.memberships m
               JOIN app.membership_roles r ON r.tenant_id = m.tenant_id AND r.membership_id = m.id
               WHERE m.tenant_id = p_tenant_id AND m.status = 'active' AND r.role = 'tenant_admin') THEN
      RETURN;
    END IF;
    -- Re-sending or correcting: reuse the admin who has not accepted yet.
    SELECT m.id INTO v_membership
    FROM app.memberships m
    JOIN app.membership_roles r ON r.tenant_id = m.tenant_id AND r.membership_id = m.id
    WHERE m.tenant_id = p_tenant_id AND m.status = 'invited' AND m.user_id IS NULL AND r.role = 'tenant_admin'
    ORDER BY (m.contact_email::text = p_email) DESC, m.created_at, m.id
    LIMIT 1;
    IF FOUND THEN
      v_resend := true;
      UPDATE app.invitations i SET cancelled_at = now()
       WHERE i.tenant_id = p_tenant_id AND i.membership_id = v_membership
         AND i.accepted_at IS NULL AND i.cancelled_at IS NULL;
      UPDATE app.memberships m
         SET display_name = p_display_name, contact_email = p_email,
             contact_phone = p_contact_phone, updated_at = now()
       WHERE m.id = v_membership AND m.status = 'invited' AND m.user_id IS NULL;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'invitation was accepted meanwhile' USING ERRCODE = '40001';
      END IF;
    ELSE
      v_membership := gen_random_uuid();
      INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, contact_phone, kind, created_by)
      VALUES (v_membership, p_tenant_id, p_display_name, p_email, p_contact_phone, 'staff', v_admin);
      INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role)
      VALUES (p_tenant_id, v_membership, 'staff', 'tenant_admin');
    END IF;
    INSERT INTO app.invitations (id, tenant_id, membership_id, email, token_hash, expires_at, created_by)
    VALUES (v_invitation, p_tenant_id, v_membership, p_email, p_token_hash, p_expires_at, v_admin);
    INSERT INTO app.audit_log (tenant_id, actor_user_id, actor_kind, action, entity_type, entity_id)
    VALUES (p_tenant_id, v_admin, 'platform_admin',
            CASE WHEN v_resend THEN 'tenant.first_admin_reinvited' ELSE 'tenant.first_admin_invited' END,
            'membership', v_membership);
    membership_id := v_membership;
    invitation_id := v_invitation;
    RETURN NEXT;
  END
  $$;
REVOKE EXECUTE ON FUNCTION app.platform_invite_first_admin(uuid, text, text, text, bytea, timestamptz) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.platform_invite_first_admin(uuid, text, text, text, bytea, timestamptz) TO mc_platform;
GRANT CREATE ON SCHEMA app TO mc_lookup;
ALTER FUNCTION app.platform_invite_first_admin(uuid, text, text, text, bytea, timestamptz) OWNER TO mc_lookup;
REVOKE CREATE ON SCHEMA app FROM mc_lookup;

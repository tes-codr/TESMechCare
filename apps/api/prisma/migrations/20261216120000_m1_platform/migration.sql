-- =====================================================================================
-- MachineCare M1 migration: platform, identity, tenants, memberships, audit, outbox.
-- Revised before any shared deployment (D-062, D-063) and approved after the M1 SQL review
-- (D-064): schema creation, membership and invitation rules, M2 columns removed,
-- idle_limit_seconds, function privileges set before ownership is handed over, lower-case
-- emails, roles matched to membership kind, session membership checks, audit rules.
--
-- Runs as mc_owner, inside one transaction. Roles are created outside migrations
-- (docker/postgres/init locally; infrastructure bootstrap in production), including
-- GRANT mc_lookup TO mc_owner WITH INHERIT FALSE, SET TRUE so ownership can be handed over.
-- References: docs/architecture.md 3.1, 3.2, 3.3, 3.11, 3.12; D-043 to D-050.
-- =====================================================================================

-- -------------------------------------------------------------------------------------
-- 0. Schema, extension, default privileges
-- -------------------------------------------------------------------------------------
-- IF NOT EXISTS: Prisma's shadow cleanup empties schema "app" but keeps it. AUTHORIZATION
-- is ignored when the schema already exists, so a test checks that mc_owner owns it.
CREATE SCHEMA IF NOT EXISTS app AUTHORIZATION mc_owner;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA app TO mc_app, mc_auth, mc_platform, mc_dispatch, mc_lookup;

CREATE EXTENSION IF NOT EXISTS citext WITH SCHEMA app;

-- No function is ever executable by PUBLIC by default (D-054, D-063). These are global
-- defaults (no IN SCHEMA): a per-schema revoke cannot remove the built-in default. They are
-- set before any function is created, for every role that creates or owns our functions:
-- mc_owner creates them, mc_lookup owns the lookup functions. Tables have no PUBLIC
-- privileges by default, so they need no default revoke; every grant below is explicit.
ALTER DEFAULT PRIVILEGES FOR ROLE mc_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
SET LOCAL ROLE mc_lookup;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
RESET ROLE;

-- -------------------------------------------------------------------------------------
-- 1. Setting helpers (D-043). A pooled connection returns '' after a transaction-local
--    setting ends; NULLIF turns that into NULL, so policies return no rows, not an error.
-- -------------------------------------------------------------------------------------
CREATE FUNCTION app.app_tenant_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(current_setting('app.tenant_id', true), '')::uuid $$;

CREATE FUNCTION app.app_user_id() RETURNS uuid
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

REVOKE EXECUTE ON FUNCTION app.app_tenant_id(), app.app_user_id() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.app_tenant_id(), app.app_user_id()
  TO mc_app, mc_auth, mc_platform, mc_dispatch, mc_lookup;

-- -------------------------------------------------------------------------------------
-- 2. Global platform tables (no tenant_id, no RLS)
-- -------------------------------------------------------------------------------------
CREATE TABLE app.module_catalogue (
  code        text PRIMARY KEY,
  name        text NOT NULL,
  depends_on  text[] NOT NULL DEFAULT '{}'
);

INSERT INTO app.module_catalogue (code, name, depends_on) VALUES
  ('REGISTRY',     'Machine Registry',               '{}'),
  ('CUSTOMER',     'Customer Management',            '{}'),
  ('INSTALLATION', 'Installation & Commissioning',   '{REGISTRY}'),
  ('WARRANTY',     'Warranty & Guarantee',           '{REGISTRY}'),
  ('SERVICE',      'Service Management',             '{REGISTRY}'),
  ('MAINTENANCE',  'Preventive Maintenance',         '{REGISTRY}'),
  ('AMC',          'AMC Management',                 '{REGISTRY}'),
  ('SPARES',       'Spare Parts',                    '{REGISTRY}'),
  ('PORTAL',       'Customer Portal',                '{REGISTRY}'),
  ('ANALYTICS',    'Analytics',                      '{}'),
  ('MOBILE',       'Engineer / Customer Mobile',     '{REGISTRY}'),
  ('SALES',        'Sales & Enquiry',                '{}'),
  ('COMMERCIAL',   'Commercial Management',          '{SALES}'),
  ('BILLING',      'Invoice & Payment',              '{COMMERCIAL}'),
  ('IOT',          'IoT Monitoring',                 '{REGISTRY}'),
  ('INTEGRATION',  'Integration Hub',                '{}');

CREATE TABLE app.platform_settings (
  id          smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  settings    jsonb NOT NULL DEFAULT '{}',
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     integer NOT NULL DEFAULT 1
);
INSERT INTO app.platform_settings (id) VALUES (1);

-- -------------------------------------------------------------------------------------
-- 3. Tenants (special policy, 3.11)
-- -------------------------------------------------------------------------------------
CREATE TABLE app.tenants (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  legal_name    text,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  timezone      text NOT NULL DEFAULT 'Asia/Kolkata',
  currency      char(3) NOT NULL DEFAULT 'INR',
  locale        text NOT NULL DEFAULT 'en-IN',
  date_format   text NOT NULL DEFAULT 'DD-MM-YYYY',
  address       jsonb,                         -- logo_file_id is added in M2 with files
  service_phone text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  version       integer NOT NULL DEFAULT 1
);

-- -------------------------------------------------------------------------------------
-- 4. Identity tables (global; mc_auth only, D-048)
-- -------------------------------------------------------------------------------------
CREATE TABLE app.users (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  -- Stored lower-case; the shared email function trims and lower-cases before every save
  -- and lookup (D-064).
  email       app.citext NOT NULL UNIQUE CHECK (email::text = lower(email::text)),
  name        text NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'deactivated')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     integer NOT NULL DEFAULT 1
);

CREATE TABLE app.user_identities (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          uuid NOT NULL REFERENCES app.users (id),
  kind             text NOT NULL CHECK (kind IN ('password', 'totp')),
  password_hash    text,
  totp_secret_enc  bytea,
  verified_at      timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, kind),
  CHECK (
    (kind = 'password' AND password_hash IS NOT NULL AND totp_secret_enc IS NULL)
    OR (kind = 'totp' AND totp_secret_enc IS NOT NULL AND password_hash IS NULL)
  )
);

CREATE TABLE app.mfa_recovery_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES app.users (id),
  code_hash   bytea NOT NULL UNIQUE,
  created_at  timestamptz NOT NULL DEFAULT now(),
  used_at     timestamptz
);

CREATE TABLE app.platform_admins (
  user_id     uuid PRIMARY KEY REFERENCES app.users (id),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.mfa_reset_requests (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_user_id         uuid NOT NULL REFERENCES app.users (id),
  target_is_tes_admin    boolean NOT NULL,
  requested_by           uuid NOT NULL REFERENCES app.users (id),
  approved_by            uuid REFERENCES app.users (id),
  reason                 text NOT NULL CHECK (length(trim(reason)) > 0),
  identity_check_method  text NOT NULL CHECK (length(trim(identity_check_method)) > 0),
  status                 text NOT NULL DEFAULT 'pending'
                         CHECK (status IN ('pending', 'approved', 'completed', 'rejected')),
  created_at             timestamptz NOT NULL DEFAULT now(),
  completed_at           timestamptz,
  CHECK (approved_by IS NULL OR approved_by <> requested_by),
  CHECK (requested_by <> target_user_id),
  -- A TES admin's reset needs a second TES admin before it can proceed (D-050).
  CHECK (NOT target_is_tes_admin OR status IN ('pending', 'rejected') OR approved_by IS NOT NULL)
);

CREATE TABLE app.user_devices (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES app.users (id),
  device_token_hash  bytea NOT NULL UNIQUE,
  label              text,
  first_seen_at      timestamptz NOT NULL DEFAULT now(),
  last_seen_at       timestamptz NOT NULL DEFAULT now(),
  mfa_verified_at    timestamptz
);

CREATE TABLE app.password_resets (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES app.users (id),
  token_hash  bytea NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.email_change_requests (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                uuid NOT NULL REFERENCES app.users (id),
  new_email              app.citext NOT NULL CHECK (new_email::text = lower(new_email::text)),
  token_hash             bytea NOT NULL UNIQUE,
  expires_at             timestamptz NOT NULL,
  confirmed_at           timestamptz,
  old_email_notified_at  timestamptz,
  created_at             timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app.auth_email_outbox (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind         text NOT NULL CHECK (kind IN ('invitation', 'password_reset', 'email_change_confirm',
                                             'email_change_notice', 'mfa_reset_notice')),
  to_email     app.citext NOT NULL,
  payload_enc  bytea,                         -- AES-256-GCM; holds the raw token (D-049)
  created_at   timestamptz NOT NULL DEFAULT now(),
  sent_at      timestamptz,
  attempts     integer NOT NULL DEFAULT 0,
  -- Once sent, the encrypted token must be gone.
  CHECK (sent_at IS NULL OR payload_enc IS NULL)
);

-- -------------------------------------------------------------------------------------
-- 5. Tenant-owned tables
-- -------------------------------------------------------------------------------------
CREATE TABLE app.tenant_settings (
  tenant_id   uuid PRIMARY KEY REFERENCES app.tenants (id),
  settings    jsonb NOT NULL DEFAULT '{}',
  updated_at  timestamptz NOT NULL DEFAULT now(),
  version     integer NOT NULL DEFAULT 1
);

CREATE TABLE app.tenant_modules (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES app.tenants (id),
  module_code  text NOT NULL REFERENCES app.module_catalogue (code),
  state        text NOT NULL CHECK (state IN ('active', 'inactive')),
  changed_at   timestamptz NOT NULL DEFAULT now(),
  changed_by   uuid,                           -- users.id of the TES admin
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, module_code)
);

CREATE TABLE app.tenant_file_controls (
  tenant_id             uuid PRIMARY KEY REFERENCES app.tenants (id),
  scan_new_uploads      boolean NOT NULL DEFAULT false,
  clean_only            boolean NOT NULL DEFAULT false,
  customer_file_access  boolean NOT NULL DEFAULT false,
  updated_at            timestamptz NOT NULL DEFAULT now(),
  version               integer NOT NULL DEFAULT 1,
  -- M5 order (D-031). The "back-scan complete" guard is a trigger added in M5 with files.
  CHECK (NOT clean_only OR scan_new_uploads),
  CHECK (NOT customer_file_access OR clean_only)
);

CREATE TABLE app.org_units (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants (id),
  type        text NOT NULL CHECK (type IN ('company', 'branch', 'department')),
  parent_id   uuid,
  name        text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES app.org_units (tenant_id, id)
);

CREATE TABLE app.distributors (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants (id),
  name        text NOT NULL,
  status      text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  contact     jsonb,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE app.memberships (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id              uuid NOT NULL REFERENCES app.tenants (id),
  user_id                uuid REFERENCES app.users (id),   -- NULL while invited; set only by accept_invitation
  display_name           text NOT NULL,
  contact_email          app.citext NOT NULL,
  -- 'customer' and customer_id are added in M2 with customers (D-060 rule 7, D-062).
  kind                   text NOT NULL CHECK (kind IN ('staff', 'distributor')),
  distributor_id         uuid,
  status                 text NOT NULL DEFAULT 'invited'
                         CHECK (status IN ('invited', 'active', 'suspended')),
  can_approve_estimates  boolean NOT NULL DEFAULT false,
  created_at             timestamptz NOT NULL DEFAULT now(),
  updated_at             timestamptz NOT NULL DEFAULT now(),
  created_by             uuid,
  version                integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, kind),      -- roles must match the membership kind (D-064)
  UNIQUE (tenant_id, id, user_id),   -- a session's membership must be its user's (D-064)
  FOREIGN KEY (tenant_id, distributor_id) REFERENCES app.distributors (tenant_id, id),
  -- D-044: nullable columns compared only with IS [NOT] NULL.
  CHECK (
    (kind = 'staff'          AND distributor_id IS NULL)
    OR (kind = 'distributor' AND distributor_id IS NOT NULL)
  ),
  CHECK (status = 'invited' OR user_id IS NOT NULL)
);
CREATE UNIQUE INDEX memberships_one_per_user_per_tenant
  ON app.memberships (tenant_id, user_id) WHERE user_id IS NOT NULL;
CREATE INDEX memberships_user ON app.memberships (user_id) WHERE user_id IS NOT NULL;

-- A role must suit the membership kind (D-064). membership_kind repeats the membership's
-- kind and the foreign key keeps the two equal; customer roles return in M2 with 'customer'.
CREATE TABLE app.membership_roles (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES app.tenants (id),
  membership_id    uuid NOT NULL,
  membership_kind  text NOT NULL,
  role             text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  UNIQUE (tenant_id, membership_id, role),
  FOREIGN KEY (tenant_id, membership_id, membership_kind)
    REFERENCES app.memberships (tenant_id, id, kind),
  CHECK (
    (membership_kind = 'staff'
      AND role IN ('tenant_admin', 'management', 'service_manager', 'contract_manager', 'engineer'))
    OR (membership_kind = 'distributor'
      AND role IN ('distributor_admin', 'distributor_engineer'))
  )
);

CREATE TABLE app.teams (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants (id),
  name        text NOT NULL,
  territory   text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id)
);

CREATE TABLE app.team_members (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES app.tenants (id),
  team_id        uuid NOT NULL,
  membership_id  uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, team_id, membership_id),
  FOREIGN KEY (tenant_id, team_id) REFERENCES app.teams (tenant_id, id),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES app.memberships (tenant_id, id)
);

CREATE TABLE app.invitations (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES app.tenants (id),
  membership_id  uuid NOT NULL,
  email          app.citext NOT NULL,
  token_hash     bytea NOT NULL UNIQUE,
  expires_at     timestamptz NOT NULL,
  accepted_at    timestamptz,
  -- A wrong invitation is cancelled and a new one created; it is never edited (D-062).
  cancelled_at   timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  FOREIGN KEY (tenant_id, membership_id) REFERENCES app.memberships (tenant_id, id),
  CHECK (num_nonnulls(accepted_at, cancelled_at) <= 1)
);

-- Sessions reference tenant memberships, so they are created after memberships.
CREATE TABLE app.sessions (
  id                    uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash            bytea NOT NULL UNIQUE,
  user_id               uuid NOT NULL REFERENCES app.users (id),
  device_id             uuid NOT NULL REFERENCES app.user_devices (id),
  active_tenant_id      uuid REFERENCES app.tenants (id),
  active_membership_id  uuid REFERENCES app.memberships (id),
  created_at            timestamptz NOT NULL DEFAULT now(),
  last_seen_at          timestamptz NOT NULL DEFAULT now(),
  idle_limit_seconds    integer NOT NULL CHECK (idle_limit_seconds > 0),
  absolute_expires_at   timestamptz NOT NULL,
  reauthenticated_at    timestamptz,
  revoked_at            timestamptz,
  revoked_reason        text,
  ip                    inet,
  user_agent            text,
  -- The active membership belongs to this session's user and to the active tenant (D-064).
  FOREIGN KEY (active_tenant_id, active_membership_id, user_id)
    REFERENCES app.memberships (tenant_id, id, user_id),
  CHECK (num_nonnulls(active_tenant_id, active_membership_id) IN (0, 2)),
  CHECK (revoked_at IS NULL OR revoked_reason IS NOT NULL)
);
CREATE INDEX sessions_user_active ON app.sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE app.numbering_sequences (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES app.tenants (id),
  doc_type        text NOT NULL,
  financial_year  text NOT NULL,
  next_value      bigint NOT NULL DEFAULT 1 CHECK (next_value > 0),
  UNIQUE (tenant_id, doc_type, financial_year)
);

CREATE TABLE app.manufacturers (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES app.tenants (id),
  name          text NOT NULL,
  is_own_brand  boolean NOT NULL DEFAULT false,
  active        boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  version       integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, name)
);

CREATE TABLE app.audit_log (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid REFERENCES app.tenants (id),   -- NULL only for platform/sign-in events
  at                  timestamptz NOT NULL DEFAULT now(),
  actor_user_id       uuid,
  actor_kind          text NOT NULL CHECK (actor_kind IN ('user', 'system', 'platform_admin')),
  action              text NOT NULL,
  entity_type         text,
  entity_id           uuid,
  reason              text,
  before              jsonb,
  after               jsonb,
  request_id          text,
  under_grace_policy  boolean NOT NULL DEFAULT false
);
CREATE INDEX audit_log_tenant_at ON app.audit_log (tenant_id, at DESC);
CREATE INDEX audit_log_entity ON app.audit_log (tenant_id, entity_type, entity_id);

CREATE TABLE app.outbox_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES app.tenants (id),
  type          text NOT NULL,
  payload       jsonb NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  attempts      integer NOT NULL DEFAULT 0
);
CREATE INDEX outbox_events_pending ON app.outbox_events (created_at) WHERE processed_at IS NULL;

CREATE TABLE app.idempotency_keys (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES app.tenants (id),
  membership_id    uuid NOT NULL,
  key              text NOT NULL CHECK (length(key) BETWEEN 1 AND 200),
  request_hash     bytea NOT NULL,
  response_status  integer,
  response_body    jsonb,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  UNIQUE (tenant_id, membership_id, key),
  FOREIGN KEY (tenant_id, membership_id) REFERENCES app.memberships (tenant_id, id)
);

-- -------------------------------------------------------------------------------------
-- 6. Row-level security: enable and force on every tenant-owned table
-- -------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tenants', 'tenant_settings', 'tenant_modules', 'tenant_file_controls', 'org_units',
    'distributors', 'memberships', 'membership_roles', 'teams', 'team_members', 'invitations',
    'numbering_sequences', 'manufacturers', 'audit_log', 'outbox_events', 'idempotency_keys'
  ] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- Standard tenant policy for mc_app and mc_owner (data migrations, D-045).
-- audit_log and tenants have their own policies below.
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'tenant_settings', 'tenant_modules', 'tenant_file_controls', 'org_units', 'distributors',
    'memberships', 'membership_roles', 'teams', 'team_members', 'invitations',
    'numbering_sequences', 'manufacturers', 'outbox_events', 'idempotency_keys'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON app.%I FOR ALL TO mc_app, mc_owner
         USING (tenant_id = app.app_tenant_id()) WITH CHECK (tenant_id = app.app_tenant_id())', t);
  END LOOP;
END $$;

-- tenants ------------------------------------------------------------------------------
CREATE POLICY app_own_tenant ON app.tenants FOR SELECT TO mc_app
  USING (id = app.app_tenant_id());
CREATE POLICY app_own_tenant_update ON app.tenants FOR UPDATE TO mc_app
  USING (id = app.app_tenant_id()) WITH CHECK (id = app.app_tenant_id());
CREATE POLICY owner_read ON app.tenants FOR SELECT TO mc_owner USING (true);
CREATE POLICY auth_signin_read ON app.tenants FOR SELECT TO mc_auth
  USING (id IN (SELECT m.tenant_id FROM app.memberships m
                WHERE m.user_id = app.app_user_id() AND m.status = 'active'));
CREATE POLICY platform_all ON app.tenants FOR ALL TO mc_platform USING (true) WITH CHECK (true);

-- memberships (sign-in rule for mc_auth only, D-048) ----------------------------------
CREATE POLICY auth_signin_read ON app.memberships FOR SELECT TO mc_auth
  USING (user_id = app.app_user_id() AND status = 'active');
CREATE POLICY platform_first_admin ON app.memberships FOR INSERT TO mc_platform
  WITH CHECK (kind = 'staff' AND status = 'invited' AND user_id IS NULL);
CREATE POLICY lookup_accept ON app.memberships FOR SELECT TO mc_lookup USING (true);
CREATE POLICY lookup_accept_update ON app.memberships FOR UPDATE TO mc_lookup
  USING (status = 'invited' AND user_id IS NULL)
  WITH CHECK (status = 'active' AND user_id IS NOT NULL);

-- membership_roles ----------------------------------------------------------------------
CREATE POLICY auth_signin_read ON app.membership_roles FOR SELECT TO mc_auth
  USING (membership_id IN (SELECT m.id FROM app.memberships m
                           WHERE m.user_id = app.app_user_id() AND m.status = 'active'));
CREATE POLICY platform_first_admin ON app.membership_roles FOR INSERT TO mc_platform
  WITH CHECK (role = 'tenant_admin');

-- invitations ---------------------------------------------------------------------------
CREATE POLICY platform_first_admin ON app.invitations FOR INSERT TO mc_platform
  WITH CHECK (accepted_at IS NULL AND cancelled_at IS NULL);
CREATE POLICY lookup_read ON app.invitations FOR SELECT TO mc_lookup USING (true);
CREATE POLICY lookup_accept_update ON app.invitations FOR UPDATE TO mc_lookup
  USING (accepted_at IS NULL) WITH CHECK (accepted_at IS NOT NULL);

-- platform-managed tenant tables (D-047) ------------------------------------------------
CREATE POLICY platform_all ON app.tenant_settings      FOR ALL TO mc_platform USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON app.tenant_modules       FOR ALL TO mc_platform USING (true) WITH CHECK (true);
CREATE POLICY platform_all ON app.tenant_file_controls FOR ALL TO mc_platform USING (true) WITH CHECK (true);
CREATE POLICY platform_default_manufacturer ON app.manufacturers FOR INSERT TO mc_platform
  WITH CHECK (is_own_brand);

-- audit_log -----------------------------------------------------------------------------
CREATE POLICY app_tenant_rows ON app.audit_log FOR SELECT TO mc_app, mc_owner
  USING (tenant_id = app.app_tenant_id());
-- Tenant code writes only user and system entries; 'platform_admin' entries come from
-- mc_platform and the lookup functions (D-064).
CREATE POLICY app_tenant_insert ON app.audit_log FOR INSERT TO mc_app, mc_owner
  WITH CHECK (tenant_id = app.app_tenant_id() AND actor_kind IN ('user', 'system'));
CREATE POLICY auth_insert_no_tenant ON app.audit_log FOR INSERT TO mc_auth
  WITH CHECK (tenant_id IS NULL);
CREATE POLICY platform_insert ON app.audit_log FOR INSERT TO mc_platform WITH CHECK (true);
CREATE POLICY platform_read_platform_rows ON app.audit_log FOR SELECT TO mc_platform
  USING (tenant_id IS NULL OR actor_kind = 'platform_admin');
CREATE POLICY lookup_read ON app.audit_log FOR SELECT TO mc_lookup USING (true);
CREATE POLICY lookup_insert ON app.audit_log FOR INSERT TO mc_lookup WITH CHECK (true);

-- outbox_events (D-046) -----------------------------------------------------------------
CREATE POLICY dispatch_read ON app.outbox_events FOR SELECT TO mc_dispatch USING (true);
CREATE POLICY dispatch_mark ON app.outbox_events FOR UPDATE TO mc_dispatch
  USING (true) WITH CHECK (true);

-- -------------------------------------------------------------------------------------
-- 7. Table grants (3.12). No role has DELETE on business records except link tables.
-- -------------------------------------------------------------------------------------
-- mc_auth: identity tables
GRANT SELECT, INSERT, UPDATE ON app.users, app.user_identities, app.mfa_reset_requests,
  app.sessions, app.user_devices, app.password_resets, app.email_change_requests TO mc_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.mfa_recovery_codes TO mc_auth;
GRANT SELECT, UPDATE ON app.auth_email_outbox TO mc_auth;
GRANT SELECT ON app.platform_admins, app.platform_settings, app.module_catalogue TO mc_auth;
GRANT SELECT (id, name, status) ON app.tenants TO mc_auth;
GRANT SELECT (id, tenant_id, user_id, kind, status, display_name) ON app.memberships TO mc_auth;
GRANT SELECT (id, tenant_id, membership_id, role) ON app.membership_roles TO mc_auth;
GRANT INSERT (id, tenant_id, actor_user_id, actor_kind, action, entity_type, entity_id, reason,
              before, after, request_id, under_grace_policy) ON app.audit_log TO mc_auth;

-- mc_app: tenant work
GRANT SELECT ON app.tenants TO mc_app;
GRANT UPDATE (name, legal_name, address, timezone, currency, locale, date_format,
              service_phone, updated_at, version) ON app.tenants TO mc_app;
GRANT SELECT, UPDATE ON app.tenant_settings TO mc_app;
GRANT SELECT ON app.tenant_modules, app.tenant_file_controls, app.module_catalogue TO mc_app;
GRANT SELECT, INSERT, UPDATE ON app.org_units, app.distributors, app.teams,
  app.numbering_sequences, app.manufacturers, app.outbox_events TO mc_app;
-- memberships: mc_app never sets user_id (only accept_invitation links a user), and never
-- changes tenant_id or kind after creation. New rows start 'invited' (column default).
GRANT SELECT ON app.memberships TO mc_app;
GRANT INSERT (id, tenant_id, display_name, contact_email, kind, distributor_id,
              can_approve_estimates, created_at, updated_at, created_by, version)
  ON app.memberships TO mc_app;
GRANT UPDATE (display_name, contact_email, distributor_id, status, can_approve_estimates,
              updated_at, version) ON app.memberships TO mc_app;
-- invitations: never edited after creation, only cancelled.
GRANT SELECT ON app.invitations TO mc_app;
GRANT INSERT (id, tenant_id, membership_id, email, token_hash, expires_at, created_at, created_by)
  ON app.invitations TO mc_app;
GRANT UPDATE (cancelled_at) ON app.invitations TO mc_app;
GRANT SELECT, INSERT, DELETE ON app.membership_roles, app.team_members TO mc_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.idempotency_keys TO mc_app;
-- audit_log: no role can set "at"; it is always the database time (D-064).
GRANT SELECT ON app.audit_log TO mc_app;
GRANT INSERT (id, tenant_id, actor_user_id, actor_kind, action, entity_type, entity_id, reason,
              before, after, request_id, under_grace_policy) ON app.audit_log TO mc_app;
GRANT INSERT ON app.auth_email_outbox TO mc_app;

-- mc_platform (D-047)
GRANT SELECT, INSERT, UPDATE ON app.tenants, app.tenant_modules, app.tenant_settings,
  app.tenant_file_controls TO mc_platform;
GRANT SELECT, UPDATE ON app.platform_settings TO mc_platform;
GRANT SELECT ON app.module_catalogue TO mc_platform;
GRANT INSERT ON app.memberships, app.membership_roles, app.invitations, app.manufacturers,
  app.auth_email_outbox TO mc_platform;
GRANT SELECT ON app.audit_log TO mc_platform;
GRANT INSERT (id, tenant_id, actor_user_id, actor_kind, action, entity_type, entity_id, reason,
              before, after, request_id, under_grace_policy) ON app.audit_log TO mc_platform;
-- files (quarantine deletion) is granted in M2 when the table exists.

-- mc_dispatch (D-046)
GRANT SELECT (id, tenant_id, type, created_at, processed_at, attempts) ON app.outbox_events TO mc_dispatch;
GRANT UPDATE (processed_at, attempts) ON app.outbox_events TO mc_dispatch;

-- mc_lookup: only what its functions need (D-045)
GRANT SELECT (id, tenant_id, membership_id, email, token_hash, expires_at, accepted_at,
              cancelled_at) ON app.invitations TO mc_lookup;
GRANT UPDATE (accepted_at) ON app.invitations TO mc_lookup;
GRANT SELECT (id, tenant_id, user_id, status) ON app.memberships TO mc_lookup;
GRANT UPDATE (user_id, status, updated_at) ON app.memberships TO mc_lookup;
GRANT SELECT (id, email, status) ON app.users TO mc_lookup;
GRANT SELECT (user_id) ON app.platform_admins TO mc_lookup;
GRANT SELECT ON app.audit_log TO mc_lookup;
GRANT INSERT (id, tenant_id, actor_user_id, actor_kind, action, entity_type, entity_id, reason,
              before, after, request_id, under_grace_policy) ON app.audit_log TO mc_lookup;

-- -------------------------------------------------------------------------------------
-- 8. Lookup functions (owned by mc_lookup, SECURITY DEFINER, fixed search_path)
--    Each one: create, revoke EXECUTE from PUBLIC, grant it to its role, and only then
--    hand ownership to mc_lookup. After the hand-over only mc_lookup could change its
--    privileges (D-054, D-063).
-- -------------------------------------------------------------------------------------
-- Shows an invitation before it is accepted. At most one row.
CREATE FUNCTION app.resolve_invitation(p_token_hash bytea)
  RETURNS TABLE (tenant_id uuid, invitation_id uuid, membership_id uuid, email app.citext,
                 expired boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, pg_temp
  AS $$
    SELECT i.tenant_id, i.id, i.membership_id, i.email, (i.expires_at <= now())
    FROM app.invitations i
    WHERE i.token_hash = p_token_hash AND i.accepted_at IS NULL AND i.cancelled_at IS NULL
    LIMIT 1
  $$;
REVOKE EXECUTE ON FUNCTION app.resolve_invitation(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.resolve_invitation(bytea) TO mc_auth;

-- Accepts an invitation for an existing or newly created user, atomically. At most one row.
-- The only way a user is linked to a membership (D-062). No row means refused, for any
-- reason, so the caller learns nothing about why.
CREATE FUNCTION app.accept_invitation(p_token_hash bytea, p_user_id uuid)
  RETURNS TABLE (tenant_id uuid, membership_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, app, pg_temp
  AS $$
  DECLARE
    v_inv record;
    v_user_email text;
  BEGIN
    -- Lock the invitation: a second, concurrent acceptance waits here and then finds it used.
    SELECT i.id, i.tenant_id, i.membership_id, i.email INTO v_inv
    FROM app.invitations i
    WHERE i.token_hash = p_token_hash AND i.accepted_at IS NULL AND i.cancelled_at IS NULL
      AND i.expires_at > now()
    FOR UPDATE;
    IF NOT FOUND THEN
      RETURN;                                  -- invalid, used, cancelled or expired
    END IF;
    -- TES admins never hold a tenant membership (D-059, D-060).
    IF EXISTS (SELECT 1 FROM app.platform_admins pa WHERE pa.user_id = p_user_id) THEN
      RETURN;
    END IF;
    -- The accepting user must be active, and their email must match the invitation, ignoring case.
    SELECT u.email::text INTO v_user_email FROM app.users u
    WHERE u.id = p_user_id AND u.status = 'active';
    IF NOT FOUND OR lower(v_user_email) <> lower(v_inv.email::text) THEN
      RETURN;
    END IF;
    -- One membership per user per tenant.
    IF EXISTS (SELECT 1 FROM app.memberships m
               WHERE m.tenant_id = v_inv.tenant_id AND m.user_id = p_user_id) THEN
      RETURN;
    END IF;
    UPDATE app.memberships m SET user_id = p_user_id, status = 'active', updated_at = now()
     WHERE m.id = v_inv.membership_id AND m.status = 'invited' AND m.user_id IS NULL;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    UPDATE app.invitations i SET accepted_at = now() WHERE i.id = v_inv.id;
    INSERT INTO app.audit_log (tenant_id, actor_user_id, actor_kind, action, entity_type, entity_id)
    VALUES (v_inv.tenant_id, p_user_id, 'user', 'invitation.accepted', 'membership', v_inv.membership_id);
    tenant_id := v_inv.tenant_id;
    membership_id := v_inv.membership_id;
    RETURN NEXT;
  END
  $$;
REVOKE EXECUTE ON FUNCTION app.accept_invitation(bytea, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.accept_invitation(bytea, uuid) TO mc_auth;

-- TES admin reads a tenant's audit records; the read itself is audited first (D-040).
CREATE FUNCTION app.platform_read_tenant_audit(p_tenant_id uuid, p_reason text, p_limit integer DEFAULT 200)
  RETURNS SETOF app.audit_log
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, app, pg_temp
  AS $$
  BEGIN
    IF app.app_user_id() IS NULL THEN
      RAISE EXCEPTION 'platform admin user not set' USING ERRCODE = '42501';
    END IF;
    -- M1-9 adds platform_admins.status; this check must then also require status = 'active'.
    IF NOT EXISTS (SELECT 1 FROM app.platform_admins pa WHERE pa.user_id = app.app_user_id()) THEN
      RAISE EXCEPTION 'not a platform admin' USING ERRCODE = '42501';
    END IF;
    IF p_reason IS NULL OR length(trim(p_reason)) = 0 THEN
      RAISE EXCEPTION 'a reason is required' USING ERRCODE = '22023';
    END IF;
    INSERT INTO app.audit_log (tenant_id, actor_user_id, actor_kind, action, reason)
    VALUES (p_tenant_id, app.app_user_id(), 'platform_admin', 'audit.read', p_reason);
    RETURN QUERY
      SELECT * FROM app.audit_log a
      WHERE a.tenant_id = p_tenant_id
      ORDER BY a.at DESC
      LIMIT least(greatest(p_limit, 1), 1000);
  END
  $$;
REVOKE EXECUTE ON FUNCTION app.platform_read_tenant_audit(uuid, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.platform_read_tenant_audit(uuid, text, integer) TO mc_platform;

-- Hand-over. The privileges above move with the function: each grant is re-attributed to
-- the new owner. A new owner needs CREATE on the schema at the moment of the change; it is
-- revoked straight after, so mc_lookup owns these functions but can never create objects.
GRANT CREATE ON SCHEMA app TO mc_lookup;
ALTER FUNCTION app.resolve_invitation(bytea) OWNER TO mc_lookup;
ALTER FUNCTION app.accept_invitation(bytea, uuid) OWNER TO mc_lookup;
ALTER FUNCTION app.platform_read_tenant_audit(uuid, text, integer) OWNER TO mc_lookup;
REVOKE CREATE ON SCHEMA app FROM mc_lookup;

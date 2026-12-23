-- M2 Machine passport: the whole M2 schema. Reviewed and tested on PostgreSQL 16, 18-Dec-2026,
-- with four corrections (site of owner or operator, history sites, append-only history grants,
-- QR functions writing both QR tables). NOT APPLIED ANYWHERE until M2-2.
-- Planned as one migration after 20261217140000_m1_10_first_admin, run as mc_owner in one
-- transaction (task M2-2). It follows architecture 3.1 (conventions), 3.4 to 3.6 (tables),
-- 3.11 (non-standard policies) and 3.12 (roles, grants, lookup functions), and D-040, D-044,
-- D-045, D-051, D-057, D-060, D-062, D-063, D-064.
--
-- Sections
--   1  Customers, sites, contacts, relationships, external IDs
--   2  Customer memberships (kind 'customer', customer_id, customer roles, membership_sites)
--   3  Files and tenant logo
--   4  Catalogue: product models, components, reading parameters
--   5  Machines and their child tables
--   6  QR: machine_qr_tokens and qr_lookup (non-standard policy, 3.11)
--   7  Attachments (machine and model owners only; others widen the CHECK in M3 and M4)
--   8  Import batches and row errors
--   9  Row-level security: enable, force, standard policy
--  10  Grants
--  11  Lookup functions: qr_resolve, qr_register, qr_remove, public_machine_card (D-063 pattern)
--  12  Data: default manufacturer and the operating-hours reading parameter for every tenant
--
-- Every tenant table: id uuid PK, tenant_id, created_at, updated_at, created_by, version,
-- UNIQUE (tenant_id, id); foreign keys between tenant tables are composite
-- (tenant_id, x_id) -> x (tenant_id, id). CHECKs compare nullable columns only with
-- IS [NOT] NULL or num_nonnulls() (D-044). Status and type columns are text NOT NULL + CHECK.

-- -------------------------------------------------------------------------------------
-- 1. Customers (architecture 3.4; FR-CUS-001 to FR-CUS-005)
-- -------------------------------------------------------------------------------------
CREATE TABLE app.customers (
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                  uuid NOT NULL REFERENCES app.tenants (id),
  legal_name                 text NOT NULL CHECK (length(btrim(legal_name)) > 0),
  display_name               text NOT NULL CHECK (length(btrim(display_name)) > 0),
  -- GSTIN when the customer has one: 15 characters, upper case (checked fully in the API).
  tax_id                     text CHECK (tax_id IS NULL OR tax_id ~ '^[0-9A-Z]{15}$'),
  billing_address            jsonb,
  status                     text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  -- Set when a distributor user created the customer (AccessScope, architecture 4.2).
  created_by_distributor_id  uuid,
  communication_prefs        jsonb NOT NULL DEFAULT '{}',
  consent_at                 timestamptz,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  created_by                 uuid,
  version                    integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by_distributor_id) REFERENCES app.distributors (tenant_id, id)
);
CREATE INDEX customers_name ON app.customers (tenant_id, lower(display_name));
CREATE INDEX customers_tax_id ON app.customers (tenant_id, tax_id) WHERE tax_id IS NOT NULL;
CREATE INDEX customers_created_by_distributor ON app.customers (tenant_id, created_by_distributor_id)
  WHERE created_by_distributor_id IS NOT NULL;

CREATE TABLE app.customer_sites (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES app.tenants (id),
  customer_id          uuid NOT NULL,
  name                 text NOT NULL CHECK (length(btrim(name)) > 0),
  address              jsonb,
  timezone             text,                -- NULL: the tenant's time zone
  operating_hours      jsonb,
  access_instructions  text,
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  version              integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, customer_id),      -- machines and membership_sites: site of that customer
  FOREIGN KEY (tenant_id, customer_id) REFERENCES app.customers (tenant_id, id)
);
CREATE INDEX customer_sites_customer ON app.customer_sites (tenant_id, customer_id);

CREATE TABLE app.contacts (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES app.tenants (id),
  customer_id          uuid NOT NULL,
  site_id              uuid,                -- NULL: the customer's contact for all sites
  name                 text NOT NULL CHECK (length(btrim(name)) > 0),
  email                app.citext CHECK (email IS NULL OR email::text = lower(btrim(email::text))),
  phone                text CHECK (phone IS NULL OR phone ~ '^\+[1-9][0-9]{7,14}$'),
  role                 text,
  communication_prefs  jsonb NOT NULL DEFAULT '{}',
  consent_at           timestamptz,
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive')),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  version              integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES app.customers (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id, customer_id) REFERENCES app.customer_sites (tenant_id, id, customer_id),
  CHECK (num_nonnulls(email, phone) >= 1)
);
CREATE INDEX contacts_customer ON app.contacts (tenant_id, customer_id);

CREATE TABLE app.customer_relationships (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES app.tenants (id),
  customer_id          uuid NOT NULL,
  kind                 text NOT NULL CHECK (kind IN ('owner', 'operator', 'dealer', 'service_provider')),
  related_customer_id  uuid,
  distributor_id       uuid,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  version              integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES app.customers (tenant_id, id),
  FOREIGN KEY (tenant_id, related_customer_id) REFERENCES app.customers (tenant_id, id),
  FOREIGN KEY (tenant_id, distributor_id) REFERENCES app.distributors (tenant_id, id),
  CHECK (num_nonnulls(related_customer_id, distributor_id) = 1),
  CHECK (related_customer_id IS NULL OR related_customer_id <> customer_id)
);
CREATE UNIQUE INDEX customer_relationships_one_each ON app.customer_relationships
  (tenant_id, customer_id, kind, coalesce(related_customer_id, distributor_id));

-- External system IDs only here, never on business tables (3.1, FR-CUS-005).
CREATE TABLE app.external_id_map (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id    uuid NOT NULL REFERENCES app.tenants (id),
  entity_type  text NOT NULL CHECK (entity_type IN ('customer', 'site', 'contact', 'machine')),
  entity_id    uuid NOT NULL,
  system       text NOT NULL CHECK (system ~ '^[a-z][a-z0-9_]{0,39}$'),
  external_id  text NOT NULL CHECK (length(btrim(external_id)) BETWEEN 1 AND 100),
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  created_by   uuid,
  version      integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, system, entity_type, external_id),
  UNIQUE (tenant_id, system, entity_type, entity_id)
);
CREATE INDEX external_id_map_entity ON app.external_id_map (tenant_id, entity_type, entity_id);

-- -------------------------------------------------------------------------------------
-- 2. Customer memberships (D-060 rule 7, D-062). Data and roles only in M2: customer users
--    cannot be invited until the portal (M5); the API refuses it with a clear message.
-- -------------------------------------------------------------------------------------
ALTER TABLE app.memberships ADD COLUMN customer_id uuid;
ALTER TABLE app.memberships
  ADD CONSTRAINT memberships_tenant_id_customer_id_fkey
  FOREIGN KEY (tenant_id, customer_id) REFERENCES app.customers (tenant_id, id);
ALTER TABLE app.memberships DROP CONSTRAINT memberships_kind_check;
ALTER TABLE app.memberships ADD CONSTRAINT memberships_kind_check
  CHECK (kind IN ('staff', 'distributor', 'customer'));
ALTER TABLE app.memberships DROP CONSTRAINT memberships_check;
ALTER TABLE app.memberships ADD CONSTRAINT memberships_kind_link CHECK (
  (kind = 'staff'          AND distributor_id IS NULL     AND customer_id IS NULL)
  OR (kind = 'distributor' AND distributor_id IS NOT NULL AND customer_id IS NULL)
  OR (kind = 'customer'    AND customer_id IS NOT NULL    AND distributor_id IS NULL)
);
-- membership_sites must name a site of the membership's own customer.
ALTER TABLE app.memberships ADD CONSTRAINT memberships_tenant_id_id_customer_id_key
  UNIQUE (tenant_id, id, customer_id);
CREATE INDEX memberships_customer ON app.memberships (tenant_id, customer_id) WHERE customer_id IS NOT NULL;

ALTER TABLE app.membership_roles DROP CONSTRAINT membership_roles_check;
ALTER TABLE app.membership_roles ADD CONSTRAINT membership_roles_role_fits_kind CHECK (
  (membership_kind = 'staff'
    AND role IN ('tenant_admin', 'management', 'service_manager', 'contract_manager', 'engineer'))
  OR (membership_kind = 'distributor' AND role IN ('distributor_admin', 'distributor_engineer'))
  OR (membership_kind = 'customer' AND role IN ('customer_admin', 'customer_user'))
);

-- Empty = all of the customer's sites (architecture 3.3).
CREATE TABLE app.membership_sites (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id      uuid NOT NULL REFERENCES app.tenants (id),
  membership_id  uuid NOT NULL,
  customer_id    uuid NOT NULL,
  site_id        uuid NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now(),
  created_by     uuid,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, membership_id, site_id),
  FOREIGN KEY (tenant_id, membership_id, customer_id)
    REFERENCES app.memberships (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, site_id, customer_id)
    REFERENCES app.customer_sites (tenant_id, id, customer_id)
);

-- -------------------------------------------------------------------------------------
-- 3. Files (architecture 3.6, 7; D-030 to D-032, D-052) and the tenant logo (D-062)
-- -------------------------------------------------------------------------------------
CREATE TABLE app.files (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id               uuid NOT NULL REFERENCES app.tenants (id),
  -- <tenant_id>/<random 32 hex>; never derived from the original name.
  storage_key             text NOT NULL CHECK (storage_key ~ '^[0-9a-f-]{36}/[0-9a-f]{32}$'),
  original_filename       text NOT NULL CHECK (length(original_filename) BETWEEN 1 AND 255),
  declared_mime           text NOT NULL,
  detected_mime           text,
  size                    bigint NOT NULL CHECK (size > 0),
  sha256                  bytea CHECK (sha256 IS NULL OR length(sha256) = 32),
  uploaded_by             uuid,             -- users.id; NULL for system files
  uploader_kind           text NOT NULL CHECK (uploader_kind IN ('staff', 'distributor', 'engineer', 'customer', 'system')),
  origin                  text NOT NULL CHECK (origin IN ('upload', 'system')),
  upload_status           text NOT NULL DEFAULT 'pending' CHECK (upload_status IN ('pending', 'stored')),
  scan_status             text NOT NULL DEFAULT 'not_scanned'
                          CHECK (scan_status IN ('not_scanned', 'pending', 'clean', 'infected', 'failed', 'not_required')),
  scanned_at              timestamptz,
  quarantined_at          timestamptz,
  deleted_at              timestamptz,      -- only for quarantined files, by a TES admin (D-032)
  converted_from_file_id  uuid,
  created_at              timestamptz NOT NULL DEFAULT now(),
  updated_at              timestamptz NOT NULL DEFAULT now(),
  created_by              uuid,
  version                 integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (storage_key),
  FOREIGN KEY (tenant_id, converted_from_file_id) REFERENCES app.files (tenant_id, id),
  CHECK (storage_key LIKE tenant_id::text || '/%'),
  -- A stored file has its verified type and hash.
  CHECK (upload_status = 'pending' OR (detected_mime IS NOT NULL AND sha256 IS NOT NULL)),
  -- System files (PDFs) need no scan; uploads never skip it.
  CHECK ((origin = 'system') = (scan_status = 'not_required')),
  CHECK (origin = 'upload' OR uploaded_by IS NULL),
  CHECK ((origin = 'system') = (uploader_kind = 'system')),
  CHECK (deleted_at IS NULL OR quarantined_at IS NOT NULL)
);
CREATE INDEX files_pending ON app.files (tenant_id, created_at) WHERE upload_status = 'pending';

ALTER TABLE app.tenants ADD COLUMN logo_file_id uuid;
ALTER TABLE app.tenants ADD CONSTRAINT tenants_logo_file_fkey
  FOREIGN KEY (id, logo_file_id) REFERENCES app.files (tenant_id, id);

-- -------------------------------------------------------------------------------------
-- 4. Catalogue (architecture 3.5; OD-15, D-057). manufacturers exists since M1.
-- -------------------------------------------------------------------------------------
CREATE TABLE app.product_models (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES app.tenants (id),
  manufacturer_id  uuid NOT NULL,
  family           text,
  model            text NOT NULL CHECK (length(btrim(model)) > 0),
  variant          text,
  active           boolean NOT NULL DEFAULT true,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       uuid,
  version          integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, id, manufacturer_id),  -- machines: the model belongs to the machine's manufacturer
  FOREIGN KEY (tenant_id, manufacturer_id) REFERENCES app.manufacturers (tenant_id, id)
);
CREATE UNIQUE INDEX product_models_name ON app.product_models
  (tenant_id, manufacturer_id, lower(coalesce(family, '')), lower(model), lower(coalesce(variant, '')));

-- Flat list in V1 (FR-MCH-004 V1 part); parent_id kept for later, unused.
CREATE TABLE app.components (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants (id),
  model_id    uuid NOT NULL,
  name        text NOT NULL CHECK (length(btrim(name)) > 0),
  parent_id   uuid,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, model_id, name),
  FOREIGN KEY (tenant_id, model_id) REFERENCES app.product_models (tenant_id, id),
  FOREIGN KEY (tenant_id, parent_id) REFERENCES app.components (tenant_id, id)
);

CREATE TABLE app.reading_parameters (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants (id),
  code        text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]{0,39}$'),
  name        text NOT NULL,
  unit        text NOT NULL,
  model_id    uuid,                         -- NULL: every model
  -- A higher value later than a lower one is expected (hours, counters): D-044-style rule
  -- for readings that go backwards (pending review).
  increasing  boolean NOT NULL DEFAULT false,
  active      boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, model_id) REFERENCES app.product_models (tenant_id, id)
);
CREATE UNIQUE INDEX reading_parameters_code ON app.reading_parameters (tenant_id, code, model_id)
  NULLS NOT DISTINCT;

-- -------------------------------------------------------------------------------------
-- 5. Machines (architecture 3.5; FR-MCH-001 to FR-MCH-007, D-020, D-026, D-044, D-051)
-- -------------------------------------------------------------------------------------
CREATE TABLE app.machines (
  -- id is the permanent Machine ID: never derived from a serial or an external ID.
  id                         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                  uuid NOT NULL REFERENCES app.tenants (id),
  manufacturer_id            uuid NOT NULL,
  model_id                   uuid NOT NULL,
  serial_raw                 text,
  -- Trimmed, upper case, no spaces (OD-15); the API writes it and the CHECK proves it.
  serial_norm                text,
  serial_missing_reason      text,
  customer_id                uuid NOT NULL,          -- current owner
  operator_customer_id       uuid,
  paying_customer_id         uuid NOT NULL,
  site_id                    uuid NOT NULL,
  -- The customer whose site the machine is at: the owner or the operator (Q-M2-3).
  site_customer_id           uuid NOT NULL,
  manufacture_date           date,
  delivery_date              date,
  installation_date          date,
  activation_date            date,
  retirement_date            date,
  lifecycle_status           text NOT NULL DEFAULT 'registered'
                             CHECK (lifecycle_status IN ('registered', 'installed', 'active', 'retired', 'replaced')),
  approval_status            text NOT NULL CHECK (approval_status IN ('approved', 'pending', 'rejected')),
  rejection_reason           text,
  connectivity_mode          text NOT NULL DEFAULT 'not_configured'
                             CHECK (connectivity_mode IN ('connected', 'non_connected', 'not_configured')),
  -- Silence never means stopped or fault: 'unknown' until a source reports a state.
  operating_status           text NOT NULL DEFAULT 'unknown'
                             CHECK (operating_status IN ('unknown', 'running', 'idle', 'stopped', 'fault')),
  operating_status_observed_at timestamptz,
  operating_status_source    text CHECK (operating_status_source IS NULL
                                         OR operating_status_source IN ('manual', 'engineer', 'customer', 'import')),
  commercial_refs            text,
  selling_distributor_id     uuid,
  created_by_distributor_id  uuid,
  replaced_by_machine_id     uuid,
  created_at                 timestamptz NOT NULL DEFAULT now(),
  updated_at                 timestamptz NOT NULL DEFAULT now(),
  created_by                 uuid,
  version                    integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, model_id, manufacturer_id)
    REFERENCES app.product_models (tenant_id, id, manufacturer_id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES app.customers (tenant_id, id),
  FOREIGN KEY (tenant_id, operator_customer_id) REFERENCES app.customers (tenant_id, id),
  FOREIGN KEY (tenant_id, paying_customer_id) REFERENCES app.customers (tenant_id, id),
  FOREIGN KEY (tenant_id, site_id, site_customer_id)
    REFERENCES app.customer_sites (tenant_id, id, customer_id),
  CHECK (site_customer_id = customer_id
         OR (operator_customer_id IS NOT NULL AND site_customer_id = operator_customer_id)),
  FOREIGN KEY (tenant_id, selling_distributor_id) REFERENCES app.distributors (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by_distributor_id) REFERENCES app.distributors (tenant_id, id),
  FOREIGN KEY (tenant_id, replaced_by_machine_id) REFERENCES app.machines (tenant_id, id),
  CHECK (num_nonnulls(serial_norm, serial_missing_reason) = 1),
  CHECK ((serial_raw IS NULL) = (serial_norm IS NULL)),
  CHECK (serial_norm IS NULL OR (serial_norm <> ''
         AND serial_norm = upper(regexp_replace(serial_raw, '\s', '', 'g')))),
  CHECK (paying_customer_id = customer_id
         OR (operator_customer_id IS NOT NULL AND paying_customer_id = operator_customer_id)),
  CHECK (operator_customer_id IS NULL OR operator_customer_id <> customer_id),
  CHECK (approval_status <> 'rejected' OR rejection_reason IS NOT NULL),
  CHECK (lifecycle_status <> 'retired' OR retirement_date IS NOT NULL),
  CHECK (lifecycle_status <> 'replaced' OR replaced_by_machine_id IS NOT NULL),
  CHECK (replaced_by_machine_id IS NULL OR replaced_by_machine_id <> id),
  CHECK (operating_status = 'unknown'
         OR (operating_status_observed_at IS NOT NULL AND operating_status_source IS NOT NULL))
);
-- AC-001: unique per manufacturer within a tenant; the same serial is fine in another tenant.
CREATE UNIQUE INDEX machines_serial ON app.machines (tenant_id, manufacturer_id, serial_norm)
  WHERE serial_norm IS NOT NULL;
CREATE INDEX machines_serial_search ON app.machines (tenant_id, serial_norm);
CREATE INDEX machines_owner ON app.machines (tenant_id, customer_id);
CREATE INDEX machines_operator ON app.machines (tenant_id, operator_customer_id)
  WHERE operator_customer_id IS NOT NULL;
CREATE INDEX machines_site ON app.machines (tenant_id, site_id);
CREATE INDEX machines_pending ON app.machines (tenant_id, created_at) WHERE approval_status = 'pending';

-- Name and value pairs: accessories, firmware and software versions (FR-MCH-004 V1 part).
CREATE TABLE app.machine_configuration (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants (id),
  machine_id  uuid NOT NULL,
  name        text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 100),
  value       text NOT NULL CHECK (length(value) <= 500),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, machine_id, name),
  FOREIGN KEY (tenant_id, machine_id) REFERENCES app.machines (tenant_id, id)
);

-- source_parts_used_id is added in M4 with parts_used (3.1).
CREATE TABLE app.machine_components (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES app.tenants (id),
  machine_id      uuid NOT NULL,
  component_id    uuid,
  name            text NOT NULL CHECK (length(btrim(name)) > 0),
  serial          text,
  installed_at    date,
  removed_at      date,
  replaced_by_id  uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  version         integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, machine_id) REFERENCES app.machines (tenant_id, id),
  FOREIGN KEY (tenant_id, component_id) REFERENCES app.components (tenant_id, id),
  FOREIGN KEY (tenant_id, replaced_by_id) REFERENCES app.machine_components (tenant_id, id),
  CHECK (removed_at IS NULL OR installed_at IS NULL OR removed_at >= installed_at),
  CHECK (replaced_by_id IS NULL OR removed_at IS NOT NULL)
);
CREATE INDEX machine_components_machine ON app.machine_components (tenant_id, machine_id);

-- Distributor access is by an active link (architecture 4.2, AC-016).
CREATE TABLE app.machine_distributor_links (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES app.tenants (id),
  machine_id      uuid NOT NULL,
  distributor_id  uuid NOT NULL,
  valid_from      timestamptz NOT NULL DEFAULT now(),
  valid_to        timestamptz,
  reason          text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  created_by      uuid,
  version         integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, machine_id) REFERENCES app.machines (tenant_id, id),
  FOREIGN KEY (tenant_id, distributor_id) REFERENCES app.distributors (tenant_id, id),
  CHECK (valid_to IS NULL OR valid_to >= valid_from)
);
CREATE UNIQUE INDEX machine_distributor_links_one_active ON app.machine_distributor_links (tenant_id, machine_id)
  WHERE valid_to IS NULL;
CREATE INDEX machine_distributor_links_distributor ON app.machine_distributor_links (tenant_id, distributor_id)
  WHERE valid_to IS NULL;

-- Owner, operator and paying changes. A future effective_at waits (applied_at NULL) until the
-- daily job applies it; the previous customer then sees nothing (D-051).
CREATE TABLE app.machine_ownership_history (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES app.tenants (id),
  machine_id        uuid NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('owner', 'operator', 'paying')),
  from_customer_id  uuid,
  to_customer_id    uuid,
  from_site_id      uuid,
  to_site_id        uuid,
  effective_at      timestamptz NOT NULL,
  applied_at        timestamptz,
  cancelled_at      timestamptz,
  reason            text NOT NULL CHECK (length(btrim(reason)) > 0),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  created_by        uuid,
  version           integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, machine_id) REFERENCES app.machines (tenant_id, id),
  FOREIGN KEY (tenant_id, from_customer_id) REFERENCES app.customers (tenant_id, id),
  FOREIGN KEY (tenant_id, to_customer_id) REFERENCES app.customers (tenant_id, id),
  FOREIGN KEY (tenant_id, from_site_id, from_customer_id)
    REFERENCES app.customer_sites (tenant_id, id, customer_id),
  FOREIGN KEY (tenant_id, to_site_id, to_customer_id)
    REFERENCES app.customer_sites (tenant_id, id, customer_id),
  CHECK (from_site_id IS NULL OR from_customer_id IS NOT NULL),
  CHECK (to_site_id IS NULL OR to_customer_id IS NOT NULL),
  CHECK (num_nonnulls(applied_at, cancelled_at) <= 1),
  -- An owner change always names the new owner; an operator change may remove the operator.
  CHECK (kind <> 'owner' OR to_customer_id IS NOT NULL),
  CHECK (kind <> 'paying' OR to_customer_id IS NOT NULL)
);
CREATE INDEX machine_ownership_history_machine ON app.machine_ownership_history (tenant_id, machine_id, effective_at);
CREATE INDEX machine_ownership_history_due ON app.machine_ownership_history (tenant_id, effective_at)
  WHERE applied_at IS NULL AND cancelled_at IS NULL;
-- At most one waiting change of each kind per machine.
CREATE UNIQUE INDEX machine_ownership_history_one_waiting ON app.machine_ownership_history (tenant_id, machine_id, kind)
  WHERE applied_at IS NULL AND cancelled_at IS NULL;

-- work_order_id is added in M3 (3.1).
CREATE TABLE app.machine_readings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES app.tenants (id),
  machine_id    uuid NOT NULL,
  parameter_id  uuid NOT NULL,
  value         numeric(14,3) NOT NULL,
  unit          text NOT NULL,
  source_type   text NOT NULL CHECK (source_type IN ('manual', 'engineer', 'customer', 'import')),
  observed_at   timestamptz NOT NULL,
  recorded_at   timestamptz NOT NULL DEFAULT now(),
  recorded_by   uuid,                       -- users.id; NULL for imports
  status        text NOT NULL CHECK (status IN ('accepted', 'pending_review', 'rejected')),
  review_note   text,
  reviewed_by   uuid,
  reviewed_at   timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  version       integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, machine_id) REFERENCES app.machines (tenant_id, id),
  FOREIGN KEY (tenant_id, parameter_id) REFERENCES app.reading_parameters (tenant_id, id),
  CHECK (observed_at <= recorded_at + interval '5 minutes'),
  CHECK ((reviewed_at IS NULL) = (reviewed_by IS NULL)),
  -- A rejected reading was always looked at by someone; pending ones not yet.
  CHECK (status <> 'rejected' OR reviewed_at IS NOT NULL),
  CHECK (status <> 'pending_review' OR reviewed_at IS NULL)
);
CREATE INDEX machine_readings_latest ON app.machine_readings (tenant_id, machine_id, parameter_id, observed_at DESC)
  WHERE status = 'accepted';

-- The machine timeline (trade-off 9). customer_id is stored at creation (D-051).
CREATE TABLE app.machine_activity_events (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES app.tenants (id),
  machine_id          uuid NOT NULL,
  customer_id         uuid,
  kind                text NOT NULL CHECK (kind ~ '^[a-z][a-z0-9_.]{2,60}$'),
  source_type         text NOT NULL CHECK (source_type IN ('manual', 'customer', 'engineer', 'system', 'import')),
  observed_at         timestamptz NOT NULL,
  recorded_at         timestamptz NOT NULL DEFAULT now(),
  actor_user_id       uuid,
  actor_kind          text NOT NULL CHECK (actor_kind IN ('user', 'system')),
  ref_type            text,
  ref_id              uuid,
  summary             text NOT NULL CHECK (length(summary) BETWEEN 1 AND 500),
  customer_visible    boolean NOT NULL DEFAULT false,
  in_service_summary  boolean NOT NULL DEFAULT false,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  created_by          uuid,
  version             integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, machine_id) REFERENCES app.machines (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES app.customers (tenant_id, id),
  CHECK ((ref_type IS NULL) = (ref_id IS NULL))
);
CREATE INDEX machine_activity_events_timeline ON app.machine_activity_events (tenant_id, machine_id, observed_at DESC);

-- -------------------------------------------------------------------------------------
-- 6. QR (FR-MCH-005, D-040). Tokens are stored as SHA-256 hashes only.
-- -------------------------------------------------------------------------------------
CREATE TABLE app.machine_qr_tokens (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants (id),
  machine_id  uuid NOT NULL,
  token_hash  bytea NOT NULL UNIQUE CHECK (length(token_hash) = 32),
  -- The last 4 characters of the token, printed under the code so staff can match a label.
  hint        text NOT NULL CHECK (hint ~ '^[A-Za-z0-9_-]{4}$'),
  revoked_at  timestamptz,
  revoked_reason text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  created_by  uuid,
  version     integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, machine_id) REFERENCES app.machines (tenant_id, id),
  CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);
CREATE UNIQUE INDEX machine_qr_tokens_one_active ON app.machine_qr_tokens (tenant_id, machine_id)
  WHERE revoked_at IS NULL;

-- Public scan has no tenant (3.11): mc_app has no grant; only the lookup functions use it.
CREATE TABLE app.qr_lookup (
  token_hash  bytea PRIMARY KEY CHECK (length(token_hash) = 32),
  tenant_id   uuid NOT NULL REFERENCES app.tenants (id),
  machine_id  uuid NOT NULL,
  FOREIGN KEY (tenant_id, machine_id) REFERENCES app.machines (tenant_id, id)
);
CREATE UNIQUE INDEX qr_lookup_one_per_machine ON app.qr_lookup (tenant_id, machine_id);

-- -------------------------------------------------------------------------------------
-- 7. Attachments (3.6). M3 adds work_order_id, contract_id, dispatch_record_id and M4
--    ticket_id, each widening the "exactly one owner" CHECK (3.1).
-- -------------------------------------------------------------------------------------
CREATE TABLE app.attachments (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES app.tenants (id),
  file_id              uuid NOT NULL,
  category             text NOT NULL CHECK (category IN
                         ('manual', 'drawing', 'certificate', 'photo', 'invoice_copy', 'other')),
  title                text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  visible_to_customer  boolean NOT NULL DEFAULT false,
  customer_id          uuid,                -- stored at creation; NULL for machine-level and model documents
  kept_after_transfer  boolean NOT NULL DEFAULT false,
  machine_id           uuid,
  model_id             uuid,
  removed_at           timestamptz,         -- hidden, never deleted
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  created_by           uuid,
  version              integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES app.files (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES app.customers (tenant_id, id),
  FOREIGN KEY (tenant_id, machine_id) REFERENCES app.machines (tenant_id, id),
  FOREIGN KEY (tenant_id, model_id) REFERENCES app.product_models (tenant_id, id),
  CONSTRAINT attachments_one_owner CHECK (num_nonnulls(machine_id, model_id) = 1),
  CHECK (model_id IS NULL OR customer_id IS NULL)
);
CREATE INDEX attachments_machine ON app.attachments (tenant_id, machine_id) WHERE machine_id IS NOT NULL;
CREATE INDEX attachments_model ON app.attachments (tenant_id, model_id) WHERE model_id IS NOT NULL;

-- -------------------------------------------------------------------------------------
-- 8. Imports (FR-CUS-004 V1 part). A batch is validated (dry run) and committed once.
-- -------------------------------------------------------------------------------------
CREATE TABLE app.import_batches (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id     uuid NOT NULL REFERENCES app.tenants (id),
  kind          text NOT NULL CHECK (kind IN ('customers', 'machines')),
  file_id       uuid NOT NULL,
  status        text NOT NULL DEFAULT 'validating'
                CHECK (status IN ('validating', 'dry_run_ready', 'committing', 'committed', 'failed')),
  row_count     integer NOT NULL DEFAULT 0 CHECK (row_count >= 0),
  error_count   integer NOT NULL DEFAULT 0 CHECK (error_count >= 0),
  -- Counts per outcome from the dry run, then from the commit: create, update, unchanged.
  summary       jsonb NOT NULL DEFAULT '{}',
  committed_at  timestamptz,
  failed_reason text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  created_by    uuid,
  version       integer NOT NULL DEFAULT 1,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, file_id) REFERENCES app.files (tenant_id, id),
  CHECK ((status = 'committed') = (committed_at IS NOT NULL)),
  CHECK (status <> 'failed' OR failed_reason IS NOT NULL),
  -- A batch with errors can never be committed.
  CHECK (status NOT IN ('committing', 'committed') OR error_count = 0)
);

CREATE TABLE app.import_row_errors (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES app.tenants (id),
  batch_id    uuid NOT NULL,
  row_number  integer NOT NULL CHECK (row_number >= 1),
  field       text,                         -- NULL: the whole row
  code        text NOT NULL CHECK (code ~ '^[a-z][a-z_]{2,40}$'),
  message     text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, batch_id) REFERENCES app.import_batches (tenant_id, id)
);
CREATE INDEX import_row_errors_batch ON app.import_row_errors (tenant_id, batch_id, row_number);

-- -------------------------------------------------------------------------------------
-- 9. Row-level security (3.1, 3.11)
-- -------------------------------------------------------------------------------------
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'customers', 'customer_sites', 'contacts', 'customer_relationships', 'external_id_map',
    'membership_sites', 'files', 'product_models', 'components', 'reading_parameters',
    'machines', 'machine_configuration', 'machine_components', 'machine_distributor_links',
    'machine_ownership_history', 'machine_readings', 'machine_activity_events',
    'machine_qr_tokens', 'qr_lookup', 'attachments', 'import_batches', 'import_row_errors'
  ] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE app.%I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;

-- Standard policy for every new tenant table except qr_lookup (3.11: lookup functions only).
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'customers', 'customer_sites', 'contacts', 'customer_relationships', 'external_id_map',
    'membership_sites', 'files', 'product_models', 'components', 'reading_parameters',
    'machines', 'machine_configuration', 'machine_components', 'machine_distributor_links',
    'machine_ownership_history', 'machine_readings', 'machine_activity_events',
    'machine_qr_tokens', 'attachments', 'import_batches', 'import_row_errors'
  ] LOOP
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON app.%I FOR ALL TO mc_app, mc_owner
         USING (tenant_id = app.app_tenant_id()) WITH CHECK (tenant_id = app.app_tenant_id())', t);
  END LOOP;
END $$;

-- mc_platform: quarantined files only, to delete on request (D-032; 3.12).
CREATE POLICY platform_quarantine_read ON app.files FOR SELECT TO mc_platform
  USING (quarantined_at IS NOT NULL);
CREATE POLICY platform_quarantine_delete ON app.files FOR UPDATE TO mc_platform
  USING (quarantined_at IS NOT NULL) WITH CHECK (quarantined_at IS NOT NULL);
-- mc_platform: the operating-hours parameter for a new tenant (with its default manufacturer).
CREATE POLICY platform_default_reading_parameter ON app.reading_parameters FOR INSERT TO mc_platform
  WITH CHECK (code = 'operating_hours' AND model_id IS NULL);

-- mc_lookup: read what the lookup functions need, and write qr_lookup (section 11).
CREATE POLICY lookup_qr_all ON app.qr_lookup FOR ALL TO mc_lookup USING (true) WITH CHECK (true);
CREATE POLICY lookup_card_read ON app.machines FOR SELECT TO mc_lookup USING (true);
CREATE POLICY lookup_card_read ON app.product_models FOR SELECT TO mc_lookup USING (true);
CREATE POLICY lookup_card_read ON app.files FOR SELECT TO mc_lookup USING (true);

-- -------------------------------------------------------------------------------------
-- 10. Grants (3.12). No role gets DELETE on business records; only link tables.
-- -------------------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE ON app.customers, app.customer_sites, app.contacts,
  app.external_id_map, app.product_models, app.components, app.reading_parameters,
  app.machine_configuration, app.machine_components, app.import_batches TO mc_app;
-- History is never rewritten: only these status columns change after insert.
GRANT SELECT, INSERT ON app.machine_distributor_links, app.machine_ownership_history,
  app.machine_readings, app.machine_activity_events, app.attachments TO mc_app;
GRANT UPDATE (valid_to, reason, updated_at, version) ON app.machine_distributor_links TO mc_app;
GRANT UPDATE (applied_at, cancelled_at, updated_at, version) ON app.machine_ownership_history TO mc_app;
GRANT UPDATE (status, review_note, reviewed_by, reviewed_at, updated_at, version) ON app.machine_readings TO mc_app;
GRANT UPDATE (customer_visible, in_service_summary, updated_at, version) ON app.machine_activity_events TO mc_app;
GRANT UPDATE (category, title, visible_to_customer, kept_after_transfer, removed_at, updated_at, version)
  ON app.attachments TO mc_app;
-- QR tokens are written only by qr_register and qr_remove, so the two tables always agree.
GRANT SELECT ON app.machine_qr_tokens TO mc_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.customer_relationships, app.membership_sites TO mc_app;
GRANT SELECT, INSERT ON app.import_row_errors TO mc_app;
-- machines: id is set on insert only; tenant_id never changes.
GRANT SELECT ON app.machines TO mc_app;
GRANT INSERT ON app.machines TO mc_app;
GRANT UPDATE (manufacturer_id, model_id, serial_raw, serial_norm, serial_missing_reason,
              customer_id, operator_customer_id, paying_customer_id, site_id, site_customer_id,
              manufacture_date, delivery_date, installation_date, activation_date, retirement_date,
              lifecycle_status, approval_status, rejection_reason, connectivity_mode,
              operating_status, operating_status_observed_at, operating_status_source,
              commercial_refs, selling_distributor_id, replaced_by_machine_id,
              updated_at, version) ON app.machines TO mc_app;
-- files: the storage key, owner and origin never change after insert.
GRANT SELECT, INSERT ON app.files TO mc_app;
GRANT UPDATE (detected_mime, sha256, upload_status, scan_status, scanned_at, quarantined_at,
              updated_at, version) ON app.files TO mc_app;
-- memberships: customer_id is set on insert only, like kind (D-062).
GRANT INSERT (customer_id) ON app.memberships TO mc_app;
-- tenants: the logo is a profile column (D-047).
GRANT UPDATE (logo_file_id) ON app.tenants TO mc_app;
-- mc_platform (3.12)
GRANT SELECT (id, tenant_id, original_filename, size, scan_status, quarantined_at, deleted_at)
  ON app.files TO mc_platform;
GRANT UPDATE (deleted_at, updated_at) ON app.files TO mc_platform;
GRANT INSERT (tenant_id, code, name, unit, increasing, created_by) ON app.reading_parameters TO mc_platform;
-- mc_auth reads memberships for sign-in with its existing column grant; customer_id is not
-- needed there. mc_dispatch and mc_admin_cli get nothing new.

-- -------------------------------------------------------------------------------------
-- 11. Lookup functions (3.12; D-040, D-054, D-063). Owned by mc_lookup, SECURITY DEFINER,
--     fixed search_path, no PUBLIC EXECUTE. mc_lookup gets only the columns each one needs.
-- -------------------------------------------------------------------------------------
GRANT SELECT (token_hash, tenant_id, machine_id), INSERT (token_hash, tenant_id, machine_id), DELETE
  ON app.qr_lookup TO mc_lookup;
GRANT SELECT (id, tenant_id, model_id, approval_status, lifecycle_status) ON app.machines TO mc_lookup;
GRANT SELECT (id, tenant_id, machine_id, token_hash, revoked_at, version),
      INSERT (tenant_id, machine_id, token_hash, hint, created_by),
      UPDATE (revoked_at, revoked_reason, updated_at, version) ON app.machine_qr_tokens TO mc_lookup;
CREATE POLICY lookup_qr_tokens ON app.machine_qr_tokens FOR ALL TO mc_lookup
  USING (tenant_id = app.app_tenant_id()) WITH CHECK (tenant_id = app.app_tenant_id());
GRANT SELECT (id, tenant_id, family, model, variant) ON app.product_models TO mc_lookup;
GRANT SELECT (id, tenant_id, storage_key, upload_status, deleted_at) ON app.files TO mc_lookup;
-- tenants (id, name, status) is already granted (M1-8); the card adds these:
GRANT SELECT (service_phone, logo_file_id) ON app.tenants TO mc_lookup;

-- Signed-in scan: which tenant and machine a token belongs to. The API compares the tenant
-- with the session's and answers 404 when they differ.
CREATE FUNCTION app.qr_resolve(p_token_hash bytea)
  RETURNS TABLE (tenant_id uuid, machine_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, pg_temp
  AS $$
    SELECT q.tenant_id, q.machine_id FROM app.qr_lookup q WHERE q.token_hash = p_token_hash
  $$;

-- Issues the machine's token, revoking any earlier one, in both tables at once; session's tenant only.
CREATE FUNCTION app.qr_register(p_machine_id uuid, p_token_hash bytea, p_hint text, p_reason text)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, app, pg_temp
  AS $$
  DECLARE
    v_tenant uuid := app.app_tenant_id();
  BEGIN
    IF v_tenant IS NULL THEN
      RAISE EXCEPTION 'tenant not set' USING ERRCODE = '42501';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('qr:' || p_machine_id::text, 0));
    IF NOT EXISTS (SELECT 1 FROM app.machines m WHERE m.id = p_machine_id AND m.tenant_id = v_tenant) THEN
      RAISE EXCEPTION 'machine not found' USING ERRCODE = 'P0002';
    END IF;
    UPDATE app.machine_qr_tokens t SET revoked_at = now(), revoked_reason = coalesce(p_reason, 'replaced'),
           updated_at = now(), version = t.version + 1
     WHERE t.tenant_id = v_tenant AND t.machine_id = p_machine_id AND t.revoked_at IS NULL;
    DELETE FROM app.qr_lookup q WHERE q.tenant_id = v_tenant AND q.machine_id = p_machine_id;
    INSERT INTO app.machine_qr_tokens (tenant_id, machine_id, token_hash, hint, created_by)
    VALUES (v_tenant, p_machine_id, p_token_hash, p_hint, app.app_user_id());
    INSERT INTO app.qr_lookup (token_hash, tenant_id, machine_id) VALUES (p_token_hash, v_tenant, p_machine_id);
  END
  $$;

-- Revokes the machine's token (label withdrawn), in both tables; session's tenant only.
CREATE FUNCTION app.qr_remove(p_machine_id uuid, p_reason text)
  RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, app, pg_temp
  AS $$
  DECLARE
    v_tenant uuid := app.app_tenant_id();
  BEGIN
    IF v_tenant IS NULL THEN
      RAISE EXCEPTION 'tenant not set' USING ERRCODE = '42501';
    END IF;
    IF p_reason IS NULL OR length(btrim(p_reason)) = 0 THEN
      RAISE EXCEPTION 'a reason is required' USING ERRCODE = '22023';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('qr:' || p_machine_id::text, 0));
    UPDATE app.machine_qr_tokens t SET revoked_at = now(), revoked_reason = p_reason,
           updated_at = now(), version = t.version + 1
     WHERE t.tenant_id = v_tenant AND t.machine_id = p_machine_id AND t.revoked_at IS NULL;
    DELETE FROM app.qr_lookup q WHERE q.tenant_id = v_tenant AND q.machine_id = p_machine_id;
  END
  $$;

-- The public card for an anonymous scan: at most one row, only for an active tenant and an
-- approved machine. Nothing about the customer, site, serial or machine ID.
CREATE FUNCTION app.public_machine_card(p_token_hash bytea)
  RETURNS TABLE (tenant_name text, service_phone text, logo_storage_key text, model_name text)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, app, pg_temp
  AS $$
    SELECT t.name,
           t.service_phone,
           (SELECT f.storage_key FROM app.files f
             WHERE f.tenant_id = t.id AND f.id = t.logo_file_id
               AND f.upload_status = 'stored' AND f.deleted_at IS NULL),
           concat_ws(' ', pm.family, pm.model, pm.variant)
    FROM app.qr_lookup q
    JOIN app.tenants t ON t.id = q.tenant_id
    JOIN app.machines m ON m.tenant_id = q.tenant_id AND m.id = q.machine_id
    JOIN app.product_models pm ON pm.tenant_id = m.tenant_id AND pm.id = m.model_id
    WHERE q.token_hash = p_token_hash AND t.status = 'active' AND m.approval_status = 'approved'
  $$;

REVOKE EXECUTE ON FUNCTION app.qr_resolve(bytea), app.qr_register(uuid, bytea, text, text),
  app.qr_remove(uuid, text), app.public_machine_card(bytea) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.qr_resolve(bytea), app.qr_register(uuid, bytea, text, text),
  app.qr_remove(uuid, text), app.public_machine_card(bytea) TO mc_app;
GRANT CREATE ON SCHEMA app TO mc_lookup;
ALTER FUNCTION app.qr_resolve(bytea) OWNER TO mc_lookup;
ALTER FUNCTION app.qr_register(uuid, bytea, text, text) OWNER TO mc_lookup;
ALTER FUNCTION app.qr_remove(uuid, text) OWNER TO mc_lookup;
ALTER FUNCTION app.public_machine_card(bytea) OWNER TO mc_lookup;
REVOKE CREATE ON SCHEMA app FROM mc_lookup;

-- -------------------------------------------------------------------------------------
-- 12. Data (D-045, D-057): for every existing tenant, the default manufacturer (own brand,
--     named after the tenant) and the operating-hours reading parameter. Runs as mc_owner,
--     one tenant at a time with app.tenant_id set, so forced policies stay in force. New
--     tenants get both from the create-tenant transaction (task M2-3).
-- -------------------------------------------------------------------------------------
DO $$
DECLARE r record;
BEGIN
  FOR r IN SELECT id, name FROM app.tenants ORDER BY id LOOP
    PERFORM set_config('app.tenant_id', r.id::text, true);
    IF NOT EXISTS (SELECT 1 FROM app.manufacturers m WHERE m.tenant_id = r.id AND m.is_own_brand) THEN
      INSERT INTO app.manufacturers (tenant_id, name, is_own_brand)
      VALUES (r.id, r.name, true)
      ON CONFLICT (tenant_id, name) DO UPDATE SET is_own_brand = true, updated_at = now(),
        version = app.manufacturers.version + 1;
    END IF;
    INSERT INTO app.reading_parameters (tenant_id, code, name, unit, increasing)
    VALUES (r.id, 'operating_hours', 'Operating hours', 'h', true)
    ON CONFLICT (tenant_id, code, model_id) DO NOTHING;
  END LOOP;
  PERFORM set_config('app.tenant_id', '', true);
END $$;

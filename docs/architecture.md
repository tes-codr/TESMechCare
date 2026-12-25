# MachineCare V1: Architecture

Approved design (step 2, 15-Dec-2026), based on BRD v1.5 and `docs/decisions.md` (OD-13 to OD-19, D-001 to D-087).
**Schema:** M1's tables are created by one migration, `20261216120000_m1_platform`, reviewed and approved (D-064). It is frozen since 17-Dec-2026 (D-062): it is never edited, and every schema change, including changes to M1 tables, is a new migration. M2 to M6 tables are approved in principle. Each milestone creates its own migration, and the SQL is shown and approved before it is run.

Contents: 1 Overview · 2 Modules · 3 Database schema · 4 Access rules · 5 API · 6 Background jobs · 7 Files · 8 Security · 9 Deployment and operations · 10 Screens · 11 Trade-offs · 12 Dependencies · 13 Milestone gates

---

## 1. Overview

```text
Browser: one React app (staff, distributor, engineer, customer areas)
        │  HTTPS, session cookie
        ▼
API process (NestJS)  ─────────────►  PostgreSQL (row-level security; app role without BYPASSRLS)
        │ outbox rows                        ▲
        ▼                                    │
Worker process  ─────────────────────────────┤  BullMQ on Redis: notifications, SLA scan, maintenance,
        │                                    │  renewals, transfers, imports, file scan and photo conversion
PDF worker process (headless Chrome) ────────┘  BullMQ queue `pdf`, limited concurrency
        ▼
S3 storage (SeaweedFS, pinned, locally and on the server; D-074) · Email (an SMTP server set in the environment; Mailpit locally) · ClamAV (from M5)
```

- One codebase (`apps/api`) with three entry points: API, worker, PDF worker. Jobs never slow down requests; headless Chrome never runs in the API process.
- Business data is written in one transaction per unit of work, with the tenant set by `withTenant()`. Transactions are never held open across email, PDF, upload or other network calls.
- Side effects leaving the database go through a **transactional outbox**: the change and its outbox row commit together, then the worker acts. Nothing is sent for a change that rolled back.
- Storage is reached only through one storage service using standard S3 calls.

---

## 2. Modules

### 2.1 `apps/api/src/common/` (infrastructure, no business rules)

| Part | Responsibility |
|---|---|
| `db` | One client per database role (`mc_app`, `mc_auth`, `mc_platform`, `mc_dispatch`; section 3.12); `withTenant(tenantId, fn)` on `mc_app`, `withSignIn(userId, fn)` on `mc_auth`. Only `auth` may use the `mc_auth` client and only `platform` the `mc_platform` client. A lint rule blocks the base clients outside `db` |
| `auth` | Sign-in, MFA, sessions and devices, invitations, password reset, email change, tenant switching, re-authentication, rate limits, breached-password check (section 8) |
| `access` | Request pipeline (4.1); builds one `AccessScope` per request |
| `audit` | `audit.record(tx, …)` in the same transaction as the change; append-only |
| `files` | The only storage service (section 7) |
| `numbering` | Document numbers per tenant, document type and financial year, using formats from tenant settings |
| `settings` | Typed tenant settings and platform settings with defaults; every **(confirm)** value lives here |
| `outbox` | Write events in the transaction; dispatch in the worker |
| `pdf` | HTML templates rendered in the PDF worker only |
| `errors` | One format: `code`, `message`, `details`, `requestId`. Missing entitlement: `MODULE_NOT_ENTITLED` |

### 2.2 `apps/api/src/modules/`

| Module | Owns | Entitlement (BRD 6.2 codes) | Uses (exported services only) |
|---|---|---|---|
| `platform` | Tenants, modules, org units, teams, distributors, memberships, roles, invitations | core | — |
| `customers` | Customers, sites, contacts, relationships, customer import/export | core (CUSTOMER) | platform |
| `machines` | Manufacturers, models, components, machines, owner/operator/payer, distributor links, transfers, QR tokens, documents, readings, timeline, machine import | REGISTRY | customers, platform |
| `coverage` | Warranty plans, machine warranties, claims, AMC contracts, visit ledger, renewals, coverage check | WARRANTY, AMC | machines |
| `service` | Tickets, SLA policies and calendars, holds, escalations, work orders, visits, checklists, estimates, parts, parts used, acknowledgements, service reports | By work-order type; parts by SPARES | machines, coverage, customers |
| `installation` | Dispatch records, installation details, commissioning, certificates, distributor-machine approval | INSTALLATION | machines, service, coverage |
| `maintenance` | Plans, machine schedules, due occurrences | MAINTENANCE | machines, service |
| `notifications` | Templates, recipient rules, in-app inbox, email, delivery attempts | core | platform |
| `reports` | Dashboards and exports from each module's exported query methods | ANALYTICS | all, read-only |

Entitlement rules:
- Work orders live in `service`, but entitlement follows the **type**: installation needs INSTALLATION, maintenance needs MAINTENANCE, breakdown and inspection need SERVICE. A tenant with Installation but not Service can still run installations (BRD 6.3).
- **SPARES** gates the parts list and recording parts used. When SPARES is off, work orders still complete without part lines, and existing replacement history stays readable.
- **PORTAL** gates all customer-user access. When PORTAL is off, customer memberships cannot sign in to that tenant.
- **MOBILE** is not used in V1. Engineer screens in the mobile browser are part of the web app and follow the work-order type's module. The MOBILE code is kept for native apps later.
- Dependency direction, no cycles: `platform ← customers ← machines ← coverage ← service ← installation, maintenance`. `notifications` and `reports` sit at the edge.

---

## 3. Database schema

### 3.1 Conventions

- Every tenant-owned table: `id uuid` PK, `tenant_id`, `created_at`, `updated_at`, `created_by`, `version` (optimistic locking), `UNIQUE (tenant_id, id)`. Child tables (lines, items, links) follow the same rule.
- Foreign keys between tenant tables are composite: `(tenant_id, x_id) → x(tenant_id, id)`.
- Settings are read only through two `STABLE` helper functions: `app_tenant_id()` = `NULLIF(current_setting('app.tenant_id', true), '')::uuid` and `app_user_id()` = the same for `app.user_id` (D-043). A pooled connection returns `''` after a transaction-local setting ends, and a plain cast would fail.
- Standard RLS policy on every tenant table: `FOR ALL TO mc_app, mc_owner USING (tenant_id = app_tenant_id()) WITH CHECK (tenant_id = app_tenant_id())`, with `FORCE ROW LEVEL SECURITY`. No setting, no rows. Tables with a different policy are listed in 3.11; all role rights are in 3.12.
- CHECK constraints compare nullable columns only through `IS [NOT] NULL`, `num_nonnulls()` or an explicit null branch, because a CHECK that evaluates to NULL passes. Enum-like status and type columns are `NOT NULL` (D-044).
- Data migrations run as `mc_owner`, loop over tenants, and set `app.tenant_id` with `set_config(…, true)` for each tenant, so forced policies stay in force. No role has `BYPASSRLS` (D-045).
- A column that points to a table built in a later milestone is added in that later milestone, together with its foreign key and any CHECK that uses it (D-060). Examples: `warranty_claims.ticket_id` and `coverage_decisions.ticket_id` in M4; `attachments.work_order_id`, `contract_id` and `dispatch_record_id` in M3 and `ticket_id` in M4, each widening the "exactly one owner" CHECK; `machine_readings.work_order_id` in M3; `machine_components.source_parts_used_id` in M4; `amc_contracts.sla_policy_id` in M4.
- Times in UTC (`timestamptz`); `date` where the meaning is a calendar day.
- Business records are never hard-deleted; status fields and end dates instead.
- Status and type columns are `text` with `CHECK` constraints.
- Money `numeric(14,2)` with `currency char(3)`; tax rates `numeric(5,2)`.
- External system IDs only in `external_id_map`, never on business tables.

### 3.2 Identity and platform (global, no `tenant_id`)

Only `mc_auth` can access the identity tables (D-048). `mc_app` has no grant on any of them.

| Table | Key columns | Access |
|---|---|---|
| `users` | email (citext, unique, CHECK lower-case: the shared `normaliseEmail` trims and lower-cases before every save and lookup, D-064), name, status | `mc_auth` |
| `user_identities` | user_id, kind (`password`, `totp`), password_hash (Argon2id), totp_secret_enc (AES-256-GCM, key from the secrets files, 9), verified_at | `mc_auth` |
| `mfa_recovery_codes` | user_id, code_hash (HMAC-SHA-256), created_at, used_at. Ten per user, each used once (D-050) | `mc_auth` |
| `mfa_reset_requests` | target_user_id, requested_by, approved_by (required when the target is a TES admin; must differ from requested_by), reason, identity_check_method, status, completed_at | `mc_auth` |
| `sessions` | token_hash, user_id, device_id, active_tenant_id, active_membership_id, created_at, last_seen_at, idle_limit_seconds (integer > 0), absolute_expires_at, reauthenticated_at, revoked_at, revoked_reason, ip, user_agent. Tenant and membership are both set or both empty; FK `(active_tenant_id, active_membership_id, user_id)` → `memberships (tenant_id, id, user_id)`, so a session can only use its own user's membership in that tenant (D-064) | `mc_auth` |
| `user_devices` | user_id, device_token_hash (long-lived device cookie), label, first_seen_at, last_seen_at, mfa_verified_at | `mc_auth` |
| `password_resets` | user_id, purpose (`password_reset`, `admin_setup`; NOT NULL, CHECK, no default; added in M1-9: D-059), token_hash, expires_at, used_at, cancelled_at (used and cancelled are exclusive; at most one open reset per user, unique index; a new request cancels the older one: D-072). Every lookup matches the purpose | `mc_auth`; `mc_admin_cli` creates or cancels `admin_setup` rows only (row policy) |
| `email_change_requests` | user_id, new_email (CHECK lower-case, D-064), token_hash, expires_at, confirmed_at, old_email_notified_at | `mc_auth` |
| `auth_email_outbox` | kind (`invitation`, `password_reset`, `email_change_confirm`, `email_change_notice`, `mfa_reset_notice`; M1-9 adds the TES admin set-up link and the notice to other TES admins), to_email, payload_enc (AES-256-GCM; holds the raw token), payload_key_id, token_expires_at (link kinds only), created_at, next_attempt_at, sent_at, failed_at, attempts. `payload_enc` is set to NULL after sending, when the token expires, and when sending finally fails; CHECKs enforce it for `sent_at` and `failed_at`, a trigger lets rows move only forward, and a job clears expired rows (D-049, D-060, D-069). Each failed attempt is logged without the token; there is no attempts table for sign-in emails. Delivery is at least once (8.2) | Row-level security (3.11): `mc_app` and `mc_platform` insert invitations; `mc_auth` inserts its own kinds, reads and updates (D-069) |
| `platform_admins` | user_id, status (`pending`, `active`, `deactivated`), added_reason, approved_by (a TES admin, or a name for the first admin), run_by, activated_at, deactivated_at, deactivated_reason (columns added in M1-9, SQL reviewed first: D-059). A new row is always `pending`; it becomes `active` only through `activate_platform_admin` (3.12), which checks that the user has a password and verified MFA (D-060). Only active admins count for approval, the last-admin rule and the go-live rule. A TES admin never has a tenant membership | `mc_auth` reads and can only call `activate_platform_admin`; it cannot add, deactivate or edit TES admins. Added, cancelled and deactivated **only** by the server command in 8.3, through its own role `mc_admin_cli` (D-058). No migration, API endpoint or screen adds or removes a TES admin |
| `platform_settings` | `settings jsonb` (one row): session limits by role, MFA re-prompt days, reset link expiry (30 min), email-change link expiry, rate limits | `mc_auth` reads; `mc_platform` reads and updates |
| `module_catalogue` | code, name, depends_on | Seed data; read by every role |

### 3.3 Tenant and organisation

| Table | Key columns / rules |
|---|---|
| `tenants` | name, legal_name, status, timezone, currency, locale, date_format, address, service_phone. `logo_file_id` is added in M2 with files (D-062). Policy in 3.11 |
| `tenant_settings` | `settings jsonb` validated by a shared Zod schema with defaults: SLA, pause reasons, tax rate, estimate tolerance, repeat-visit days, reading staleness days, renewal reminder days, alert thresholds, maintenance overdue escalation days, engineer history days (90), numbering formats per document type, file limits, PDF worker limits |
| `tenant_modules` | module_code, state (`active`, `inactive`), changed_at, changed_by; dependency check on change |
| `tenant_file_controls` | scan_new_uploads, clean_only, customer_file_access; set only in order (section 7) |
| `org_units` | type (`company`, `branch`, `department`), parent_id, name. Reporting only |
| `teams`, `team_members` | name, territory; membership_id. Teams are the tenant's user groups (FR-PLT-002) |
| `distributors` | name, status, contact details |
| `memberships` | user_id (NULL while `invited`; set only by `accept_invitation`), display_name, contact_email (stored lower-case and trimmed; one membership per email per tenant, whatever its status: D-072; tenant screens read these, never `users`: D-048), contact_phone (E.164, required on the form for engineers; contact only, never a sign-in name; `mc_auth` has no access: D-072), kind (`staff`, `distributor`, `customer`; `customer_id` with its FK from M2, set on insert only; CHECK `memberships_kind_link`: staff has neither link, distributor only `distributor_id`, customer only `customer_id`: D-062, D-077), distributor_id, status (`invited`, `active`, `suspended`), can_approve_estimates. UNIQUE `(tenant_id, id, kind)` and `(tenant_id, id, user_id)` for the role and session foreign keys (D-064). CHECK: kind matches the link, written with `IS [NOT] NULL`; `status = 'invited' OR user_id IS NOT NULL`. `mc_app` cannot set `user_id` or `status` on insert, nor change `user_id`, `tenant_id` or `kind` (column grants, D-062). Policy in 3.11 |
| `skills` | name, active. Tenant-maintained list (D-041, built in M3) |
| `membership_skills` | membership_id, skill_id. Missing skill gives a warning on assignment, never a block |
| `idempotency_keys` | membership_id, key, request_hash, response_status, response_body, created_at, expires_at; UNIQUE (tenant_id, membership_id, key) |
| `membership_roles` | membership_id, membership_kind, role; one membership can have several. FK `(tenant_id, membership_id, membership_kind)` → `memberships (tenant_id, id, kind)`, and a CHECK allows staff roles (`tenant_admin`, `management`, `service_manager`, `contract_manager`, `engineer`) only on staff memberships and distributor roles (`distributor_admin`, `distributor_engineer`) only on distributor memberships (D-064). Customer roles return in M2 with the `customer` kind |
| `membership_sites` | membership_id, site_id. Empty = all of the customer's sites |
| `invitations` | email, membership_id, token_hash, expires_at, accepted_at, cancelled_at (accepted and cancelled are exclusive). Never edited after creation; `mc_app` can only set `cancelled_at`, and a correction is a new invitation (D-062). Looked up before a tenant is known: see 3.11 |
| `numbering_sequences` | doc_type, financial_year, next_value; row locked during issue |
| `audit_log` | tenant_id (null only for platform-level events), at (always the database time: no role may set it), actor_user_id, actor_kind (`user`, `system`, `platform_admin`), action, entity_type, entity_id, reason, before, after, request_id, under_grace_policy. Policy in 3.11 |
| `external_id_map` | entity_type, entity_id, system, external_id; UNIQUE (tenant_id, system, entity_type, external_id) |
| `outbox_events` | type, payload, created_at, processed_at, attempts. Policy in 3.11 |

### 3.4 Customers

| Table | Key columns / rules |
|---|---|
| `customers` | legal_name, display_name, tax_id (GSTIN: 15 characters, upper case, checked when present; **not unique**, the screen warns when another customer already uses it: D-077), billing_address, status (`active`, `inactive`), created_by_distributor_id, communication_prefs, consent_at |
| `customer_sites` | customer_id, name, address, timezone (NULL: the tenant's), operating_hours, access_instructions, status; UNIQUE (tenant_id, id, customer_id) |
| `contacts` | customer_id, site_id? (FK with customer_id: a site of the same customer), name, email (lower-case), phone (E.164), role, communication_prefs, consent_at, status; email or phone required |
| `customer_relationships` | customer_id, kind (`owner`, `operator`, `dealer`, `service_provider`), related_customer_id or distributor_id; CHECK `num_nonnulls(related_customer_id, distributor_id) = 1` |
| `import_batches` | kind (`customers`, `machines`), file_id, status (`validating`, `dry_run_ready`, `committing`, `committed`, `failed`), row_count, error_count, summary (create, update, unchanged counts), committed_at, failed_reason. CHECK: a batch with errors can never be committing or committed |
| `import_row_errors` | batch_id, row_number, field (NULL: whole row), code, message |

### 3.5 Catalogue and machines

| Table | Key columns / rules |
|---|---|
| `manufacturers` | name, is_own_brand. One created from the tenant name for each tenant; built in M2, which also adds it to tenants created in M1 (D-057). The table itself exists from M1 |
| `product_models` | manufacturer_id, family, model, variant, active; UNIQUE (tenant_id, id, manufacturer_id) |
| `components` | model_id, name, parent_id (nullable, unused in V1). No part link: part compatibility is Later (FR-SPR-001) |
| `machines` | **id = permanent Machine ID.** manufacturer_id; model_id (FK `(tenant_id, model_id, manufacturer_id)`); serial_raw, serial_norm (written by the API; CHECK proves it is trimmed, upper case, no spaces), serial_missing_reason; customer_id (current owner); operator_customer_id?; paying_customer_id with `CHECK (paying_customer_id = customer_id OR (operator_customer_id IS NOT NULL AND paying_customer_id = operator_customer_id))` (D-044); reset to owner when it stops being either, audited (D-026); site_id with **site_customer_id**: the site belongs to the owner or the operator (FK `(tenant_id, site_id, site_customer_id)` and CHECK `site_customer_id = customer_id OR site_customer_id = operator_customer_id`, D-077). When the operator is removed or changed, the API moves the site and the paying customer in the same transaction; manufacture/delivery/installation/activation/retirement dates; lifecycle_status (`registered`, `installed`, `active`, `retired`, `replaced`; retired needs retirement_date, replaced needs replaced_by_machine_id); approval_status (`approved`, `pending`, `rejected`) + rejection_reason; connectivity_mode (`connected`, `non_connected`, `not_configured`); operating_status (default `unknown`; any other value needs observed_at and source, so silence never means stopped or fault); commercial_refs (text); selling_distributor_id?; created_by_distributor_id?; replaced_by_machine_id?. Partial UNIQUE (tenant_id, manufacturer_id, serial_norm) WHERE serial_norm IS NOT NULL. CHECK `num_nonnulls(serial_norm, serial_missing_reason) = 1`; CHECK `approval_status <> 'rejected' OR rejection_reason IS NOT NULL` |
| `machine_configuration` | machine_id, name, value. Accessories and firmware/software versions are recorded here (FR-MCH-004) |
| `machine_components` | machine_id, component_id?, name, serial, installed_at, removed_at, replaced_by_id, source_parts_used_id (replacement history, AC-019) |
| `machine_distributor_links` | machine_id, distributor_id, valid_from, valid_to, reason; partial UNIQUE (machine_id) WHERE valid_to IS NULL. Add-only: `mc_app` updates only valid_to and reason (D-077) |
| `machine_ownership_history` | machine_id, kind (`owner`, `operator`, `paying`), from/to customer and site (each site must belong to its customer: FKs `(tenant_id, from_site_id, from_customer_id)` and `(tenant_id, to_site_id, to_customer_id)` to `customer_sites`, D-077), effective_at, applied_at, cancelled_at, reason. At most one waiting change per kind per machine. Add-only: `mc_app` updates only applied_at and cancelled_at |
| `machine_qr_tokens` | machine_id, token_hash, hint (last 4 characters, printed on the label), created_at, revoked_at, revoked_reason; one active token per machine. Written only by `qr_register` and `qr_remove`, together with `qr_lookup`, one call at a time per machine; `mc_app` only reads it (D-077) |
| `qr_lookup` | token_hash (PK), tenant_id, machine_id; one row per machine. Nothing else (D-040). A replaced token's row is deleted; its history stays in `machine_qr_tokens`. Policy in 3.11 |
| `reading_parameters` | code, name, unit, model_id? (NULL: every model; UNIQUE (tenant_id, code, model_id) NULLS NOT DISTINCT), increasing (a lower value goes to review); `operating_hours` seeded for every tenant |
| `machine_readings` | machine_id, parameter_id (FK; D-077), value, unit, source_type (`manual`, `engineer`, `customer`, `import`), observed_at (not in the future), recorded_at, recorded_by, status (`accepted`, `pending_review`, `rejected`), review_note, reviewed_by, reviewed_at, work_order_id? (M3). A lower value of an increasing parameter than the last accepted reading goes to `pending_review`. Add-only: `mc_app` updates only the review columns |
| `machine_activity_events` | machine_id, customer_id (the owner or operator the entry belongs to, stored at creation; NULL for machine-level facts: D-051), kind, source_type (`manual`, `customer`, `engineer`, `system`, `import`; `iot`/`erp` later), observed_at, recorded_at, actor_user_id, actor_kind, ref_type, ref_id, summary, customer_visible, in_service_summary (dates, work done, parts and coverage entries that a later owner or operator may see). Add-only: `mc_app` updates only the two visibility flags (D-077) |

### 3.6 Files

| Table | Key columns / rules |
|---|---|
| `files` | storage_key (`<tenant_id>/<32 hex>`, unique), original_filename, declared_mime, detected_mime, size, sha256, uploaded_by, uploader_kind (`staff`, `distributor`, `engineer`, `customer`, `system`), origin (`upload`, `system`), upload_status (`pending`, `stored`; stored needs detected type and hash), scan_status (`not_scanned`, `pending`, `clean`, `infected`, `failed`, `not_required`; `not_required` exactly for system files), scanned_at, quarantined_at, deleted_at (quarantined files only, D-032), converted_from_file_id. `mc_app` never changes the key, owner or origin |
| `attachments` | file_id, category (`manual`, `drawing`, `certificate`, `photo`, `invoice_copy`, `other`), title, visible_to_customer, customer_id (stored at creation; NULL for machine and model documents such as manuals: D-051), kept_after_transfer (staff choice at transfer), removed_at (hidden, never deleted), exactly one of machine_id / model_id in M2 (CHECK `num_nonnulls(…) = 1`, widened by ticket_id / work_order_id / contract_id / dispatch_record_id later). Add-only: `mc_app` updates only category, title, visibility, kept_after_transfer and removed_at |

### 3.7 Installation

| Table | Key columns / rules |
|---|---|
| `dispatch_records` | machine_id, site_id, dispatch_ref, dispatch_date, delivery_date, delivery_ack_name, delivery_ack_at, discrepancies. Delivery evidence as attachments |
| `installation_details` | work_order_id, site_readiness (`unknown`, `ready`, `not_ready`), readiness_notes, required_resources, planned_date |
| `commissioning_records` | work_order_id, observations, pending_actions, acknowledgement_id, certificate_document_id, signed_off_at |

### 3.8 Coverage

| Table | Key columns / rules |
|---|---|
| `warranty_plans` | name, manufacturer_id?, model_id?, months, hours_limit?, commencement_event (`installation_signoff`, `delivery`, `invoice_date`), terms, active |
| `warranty_plan_terms` | plan_id, component_id, months, hours_limit |
| `warranty_plan_exclusions` | plan_id, component_id?, failure_category_id?, note |
| `failure_categories` | name |
| `machine_warranties` | machine_id, plan_id, terms_snapshot (jsonb), start_event, start_date, end_date (from start_date, never approval date), hours_limit, status (`pending_approval`, `active`, `expired`, `void`, `rejected`) |
| `warranty_claims` | number, ticket_id, machine_warranty_id, component_id?, failure_category_id, status (`submitted`, `approved`, `rejected`), decision_reason, is_exception, repair_cost |
| `amc_contracts` | number, customer_id, coverage_type (`comprehensive`, `non_comprehensive`, `labour_only`, `preventive_only`, `custom`), start_date, end_date, price_before_tax, tax_rate, currency, scope, exclusions, sla_policy_id?, counter_scope (`contract`, `machine`), breakdown_visits, preventive_visits, visit_rules, auto_renew (default false) + authorised_by, status (`draft`, `active`, `expired`, `cancelled`, `renewed`), renewed_from_id |
| `amc_contract_machines` | contract_id, machine_id, from_date, to_date, visit overrides, transfer_review (`none`, `pending`, `kept`, `ended`). An owner or operator change sets `pending`; the coverage check then returns "pending review" for that machine until the contract manager decides (D-051) |
| `amc_visit_ledger` | contract_id, machine_id?, kind (`breakdown`, `preventive`), delta, work_order_visit_id (UNIQUE when set), reason, at, by. Balance = included + sum(delta) |
| `amc_renewals` | contract_id, reminders_sent, customer_decision, decided_at, enquiry_from_portal |
| `coverage_decisions` | ticket_id / work_order_id, evaluated_at, suggested (`warranty`, `amc`, `chargeable`, `pending_review`), explanation (jsonb), final, overridden_by, override_reason. `pending_review` never becomes chargeable automatically |

### 3.9 Service

| Table | Key columns / rules |
|---|---|
| `working_calendars`, `calendar_holidays` | name, weekly_hours; date, name |
| `sla_policies` | name, is_24x7, calendar_id?, targets per priority, pausing_reasons |
| `tickets` | number, customer_id (the raising owner or operator, stored at creation and used by AccessScope: D-051), site_id, machine_id, component_id?, channel (`portal`, `phone`, `email`, `staff`), category, severity, priority, impact, preferred_visit_window (customer's availability), status (`registered`, `triage`, `assigned`, `diagnosis`, `resolution`, `on_hold`, `customer_confirmation`, `closed`, `cancelled`), status_before_hold, escalation_level, coverage_decision_id, SLA snapshot (sla_policy_id, sla_source, targets_version, response_target_at, resolution_target_at, first_response_at, resolved_at, closed_at), duplicate_of_id, raised_by_membership_id |
| `ticket_updates` | kind (`note`, `message`, `call`, `status_change`, `escalation`), visibility (`internal`, `customer`), body, counts_as_first_response, by, at |
| `ticket_holds` | reason, pauses_resolution (copied from settings at start), started_at, ended_at, by |
| `ticket_clock_segments` | closed and reopened intervals, so closed time is never counted |
| `ticket_sla_alerts` | clock, threshold, targets_version, sent_at; UNIQUE on all (D-019) |
| `ticket_links` | related_ticket_id, kind (`duplicate`, `related`) |
| `work_orders` | number, type (`installation`, `breakdown`, `maintenance`, `inspection`), ticket_id?, maintenance_due_id?, machine_id, site_id, status (`open`, `scheduled`, `in_progress`, `on_hold`, `completed`, `cancelled`), lead_membership_id, team_id?, treatment (`warranty`, `amc`, `chargeable`, `pending_review`), amc_contract_id?, opened_while_module_active, completed_at, ready_for_invoicing_at, diagnosis, root_cause, corrective_action, closure_code. CHECK `type <> 'breakdown' OR ticket_id IS NOT NULL`; CHECK `type <> 'maintenance' OR maintenance_due_id IS NOT NULL`. Table built in M3; the `ticket_id` foreign key and its CHECK are added in M4, the maintenance one in M5 (D-052) |
| `work_order_visits` | engineer_membership_id, mode (`onsite`, `remote`), planned_start, planned_end, arrived_at, departed_at, labour_minutes, travel_minutes, outcome, cancelled |
| `checklist_templates`, `checklist_items` | name, kind, model_id?, version; seq, label, type, unit, min, max, required |
| `checklist_results` | work_order_id, template_id, template_version, item_id, value, passed, note |
| `estimates` | number, work_order_id, revision, status (`draft`, `shared`, `approved`, `rejected`, `superseded`, `withdrawn`), issued_to_customer_id (set when shared, never changed), withdrawn_reason, currency, totals, created_by_membership_id, created_by_distributor_id?. Approved rows immutable (trigger). Partial UNIQUE (tenant_id, work_order_id) WHERE status = 'approved', and the same WHERE status = 'shared' (D-052). CHECK `status = 'draft' OR issued_to_customer_id IS NOT NULL` |
| `estimate_lines` | kind (`labour`, `travel`, `part`), part_id?, description, qty, unit_price, amount_before_tax, tax_rate, tax_amount |
| `estimate_decisions` | decision, method (`portal`, `phone`, `email`, `onsite_acknowledgement`, `other`), approver_name, approver_membership_id?, decided_at, recorded_by, attachment_file_id?, acknowledgement_id? |
| `chargeable_overrides` | work_order_id, reason, by, at |
| `work_order_charges` | actual lines; over tolerance ⇒ new estimate revision |
| `parts` | part_number (UNIQUE per tenant), name, unit, active |
| `parts_used` | work_order_id, visit_id, part_id, qty, replaced_component_id?, removed_serial, installed_serial; writes the `machine_components` replacement in the same transaction |
| `acknowledgements` | signer_name, designation, signed_at, signature_file_id, captured_by |
| `generated_documents` | kind (`commissioning_certificate`, `service_report`, `estimate`), number, revision, file_id (origin `system`), sha256, supersedes_id, machine_id, work_order_id. Never updated |
| `feedback` | ticket_id, rating, comment |

### 3.10 Maintenance and notifications

| Table | Key columns / rules |
|---|---|
| `maintenance_plans` | name, model_id? or machine_id?, trigger (`calendar`, `hours`, `calendar_or_hours`), interval_months, interval_hours, planning_window_days, checklist_template_id, est_duration, safety, tools, parts, uses_amc_preventive_visit |
| `machine_maintenance_schedules` | plan_id, machine_id, last_done_date, last_done_hours, next_due_date, next_due_hours, status |
| `maintenance_due` | schedule_id, due_key (UNIQUE per schedule), due_date/hours, work_order_id, overdue_reminded_at, escalated_at (AC-018 "created once") |
| `notification_templates` | tenant_id? (null = product default), event, channel (`in_app`, `email`), subject, body. Policy in 3.11 |
| `notification_rules` | event, recipient roles or relations, delay (for escalations) |
| `notifications` | event, recipient, channel, dedupe_key (UNIQUE), payload, status (`queued`, `sent`, `failed`), read_at |
| `notification_attempts` | notification_id, at, result, error |

### 3.11 Tables with a non-standard policy

| Table | Why | Policy |
|---|---|---|
| Global tables in 3.2 | Not tenant data; needed before a tenant is chosen | No `tenant_id`, no RLS. Reached only by the roles named in 3.2 through table grants. Exception: `auth_email_outbox` (below) |
| `_prisma_migrations` | Prisma Migrate's history table, created by `migrate deploy` in schema `public` (kept there, outside `app`) | Owned by `mc_owner`; no application role (`mc_app`, `mc_auth`, `mc_platform`, `mc_dispatch`, `mc_lookup`) has any privilege on it or can create anything in `public` (tested, D-063); no tenant data |
| `tenants` | Sign-in must show tenant names; tenants are created by TES | `mc_app`: SELECT `id = app_tenant_id()`; UPDATE profile columns only (3.12). `mc_auth`: SELECT where `id` is in the signing-in user's active memberships. `mc_platform`: SELECT, INSERT, UPDATE all rows. `mc_owner`: SELECT all (data migrations). `mc_lookup`: SELECT branding columns |
| `memberships` | Sign-in lists the user's tenants (D-013, D-048) | `mc_app`: standard policy only. `mc_auth`: SELECT only, where `user_id = app_user_id()` and status `active` (columns id, tenant_id, user_id, kind, status, display_name). The user ID is set only in `mc_auth` transactions (sign-in, tenant switch). Accepting an invitation goes through `accept_invitation` (3.12), never a direct update. `mc_platform`: no direct access; the first tenant admin is created only through `platform_invite_first_admin` (3.12, D-060) |
| `invitations` | Accepting an invitation happens before a tenant is known | Standard policy for `mc_app`. Shown through `resolve_invitation(token_hash)` and `invitation_details(token_hash)` (tenant name, email, usable: D-072) and accepted through `accept_invitation(token_hash, user_id)` (3.12) |
| `qr_lookup` | Public QR scan has no tenant | `mc_app` has no grant. Read only through `qr_resolve(token_hash)` and `public_machine_card(token_hash)`; written only through `qr_register(machine_id, token_hash, hint, reason)` and `qr_remove(machine_id, reason)`, which use `app_tenant_id()`, lock per machine and write `machine_qr_tokens` in the same call (3.12, D-077). `mc_lookup`: policy `USING (true)` on `qr_lookup`, and the tenant-scoped `lookup_qr_tokens` policy on `machine_qr_tokens` |
| `notification_templates` | Product defaults shared by all tenants | `mc_app`: SELECT `tenant_id = app_tenant_id() OR tenant_id IS NULL`; INSERT/UPDATE/DELETE `tenant_id = app_tenant_id()` only. Defaults only by migration |
| `audit_log` | Platform and sign-in events have no tenant | INSERT for `mc_app`, `mc_auth`, `mc_platform` and `mc_lookup` is a column grant without `at` (D-064). `mc_app`: SELECT `tenant_id = app_tenant_id()`; INSERT `tenant_id = app_tenant_id() AND actor_kind IN ('user', 'system')`. `mc_auth`: INSERT `WITH CHECK (tenant_id IS NULL)` (D-049). `mc_platform`: INSERT any; SELECT `tenant_id IS NULL OR actor_kind = 'platform_admin'`; a tenant's own rows only through `platform_read_tenant_audit(tenant_id, reason)` (D-040). No role has UPDATE or DELETE |
| `outbox_events` | The dispatcher finds new events across tenants | Standard policy for `mc_app`. `mc_dispatch`: SELECT and UPDATE policies `USING (true)` with column grants: SELECT `id`, `tenant_id`, `type`, `created_at`, `processed_at`, `attempts`; UPDATE `processed_at`, `attempts`. Never `payload` (D-046) |
| `auth_email_outbox` | Tenant code creates invitation emails in its own transaction; each role may queue only its own kinds | Global, no `tenant_id`, row-level security forced (D-069). INSERT `mc_app`, `mc_platform`: `kind = 'invitation' AND payload_enc IS NOT NULL`. INSERT `mc_auth`: the two notices, or `password_reset` / `email_change_confirm` with a payload. `mc_auth`: SELECT and UPDATE `USING (true)`. No other role has a policy, so `mc_owner` sees no rows. Column grants: inserters set only `id`, `kind`, `to_email`, `payload_enc`, `payload_key_id`, `token_expires_at`; `mc_auth` updates only `payload_enc`, `sent_at`, `failed_at`, `attempts`, `next_attempt_at` |
| `manufacturers`, `tenant_settings`, `tenant_modules`, `tenant_file_controls`, `files` | TES admin creates and manages these for a tenant | Standard policy for `mc_app`, plus the `mc_platform` policies in 3.12 |

### 3.12 Database roles, policies and grants

| Role | Login | Used by | Rights |
|---|---|---|---|
| `mc_owner` | Yes (migrations only) | Migration runner | Owns all tables and functions except the lookup functions. Same tenant policy as `mc_app`, plus SELECT on `tenants`, so data migrations work per tenant (D-045) |
| `mc_app` | Yes | API and workers, all tenant work | DML on tenant tables under the standard policy. `tenants`: SELECT own row; UPDATE only `name`, `legal_name`, `address`, `timezone`, `currency`, `locale`, `date_format`, `service_phone` of its own tenant, never `status` (D-047; `logo_file_id` joins in M2). `memberships` and `invitations`: column grants as in 3.3 (D-062). `audit_log`: SELECT, and INSERT without `at` and only `user` or `system` entries (D-064). `auth_email_outbox`: INSERT invitations only (column grant and policy, D-069). From M2 (D-077): history tables (`machine_distributor_links`, `machine_ownership_history`, `machine_readings`, `machine_activity_events`, `attachments`) are SELECT and INSERT with UPDATE of their status columns only, never DELETE; `machine_qr_tokens` SELECT only; `machines` and `files` column-limited UPDATE (id, tenant, storage key, owner and origin never change); `memberships.customer_id` on insert only; `tenants.logo_file_id`; DELETE only on the link tables `customer_relationships` and `membership_sites`. No access to 3.2 identity tables or `qr_lookup` |
| `mc_auth` | Yes | `auth` module only | SELECT, INSERT, UPDATE on `users`, `user_identities`, `mfa_reset_requests`, `sessions`, `user_devices`, `password_resets`, `email_change_requests`; also DELETE on `mfa_recovery_codes`. `auth_email_outbox`: SELECT, UPDATE of the delivery columns, and INSERT of its own kinds only (password reset, email-change confirmation and notices; column grant and policy, D-069). SELECT only on `platform_admins`, `platform_settings`, `module_catalogue`. Sign-in read rules on `tenants`, `memberships` and `membership_roles` (3.11), column grants only. `audit_log`: INSERT with no tenant. EXECUTE `resolve_invitation`, `invitation_details`, `accept_invitation` and `activate_platform_admin`. Cannot add, deactivate or edit `platform_admins` (D-058, D-060) |
| `mc_platform` | Yes | `platform` service and the "list active tenants" job step | Listed below (D-047) |
| `mc_dispatch` | Yes | Outbox dispatcher | `outbox_events` as in 3.11 (D-046) |
| `mc_lookup` | **No** | Owns the `SECURITY DEFINER` functions below | Its own SELECT (and the stated writes) policies, `USING (true)`, with only the column grants each function needs (D-045) |
| `mc_admin_cli` | Yes, used only by the TES admin command (8.3); the running app never has its credentials | TES admin command | The only role that can INSERT or UPDATE `platform_admins`. Also: create the person's `users` row; create and cancel `admin_setup` rows in `password_resets` only (row policy, D-059); insert into `auth_email_outbox`; revoke sessions and reset MFA of TES admins; insert audit rows with no tenant; EXECUTE `tes_admin_email_in_use`. No access to tenant business data. Exact grants shown as SQL in M1-9 (D-058, D-059, D-060) |

**`mc_platform`, per table (D-047)**

| Table | Rights |
|---|---|
| `tenants` | SELECT, INSERT all columns; UPDATE all columns including `status` |
| `tenant_modules` | SELECT, INSERT, UPDATE (state changes run the dependency check in the service) |
| `tenant_settings` | SELECT, INSERT (defaults at creation), UPDATE |
| `tenant_file_controls` | SELECT, INSERT, UPDATE (step order enforced by a trigger as well as the service) |
| `platform_settings` | SELECT, UPDATE |
| `memberships`, `membership_roles`, `invitations` | No direct grants. The first tenant admin is invited (and re-invited) only through `platform_invite_first_admin`, which refuses when the tenant already has an active tenant admin and writes an audit entry (D-060). The M1 `platform_first_admin` policies and INSERT grants were removed by migration `20261217140000_m1_10_first_admin` (SQL in `docs/design/m1-10-first-admin.sql`) |
| `manufacturers` | INSERT only: the own-brand manufacturer for a new tenant (policy `is_own_brand`; from M2, D-057). Existing tenants got theirs from the M2 migration |
| `reading_parameters` | INSERT only: `operating_hours` for a new tenant (policy, M2) |
| `files` | SELECT (id, tenant_id, original_filename, size, scan_status, quarantined_at, deleted_at) and UPDATE (`deleted_at`) on rows `WHERE quarantined_at IS NOT NULL`: deletion of quarantined files on request (D-032) |
| `audit_log` | INSERT; SELECT as in 3.11 |
| `auth_email_outbox` | INSERT invitations only (column grant and policy, D-069) |
| `module_catalogue` | SELECT |

**Lookup functions (all owned by `mc_lookup`, `SECURITY DEFINER`, `SET search_path = pg_catalog, app, pg_temp`, `REVOKE EXECUTE … FROM PUBLIC`)**

| Function | Returns | EXECUTE granted to | `mc_lookup` needs | Built in |
|---|---|---|---|---|
| `resolve_invitation(token_hash)` | At most one row: `tenant_id`, `invitation_id`, `membership_id`, email, expired flag | `mc_auth` | SELECT `invitations (id, tenant_id, membership_id, email, token_hash, expires_at, accepted_at)` | M1 |
| `invitation_details(token_hash)` | At most one row: tenant name, invited email, `usable` (not expired, tenant active, membership still invited). Unused, uncancelled invitations only | `mc_auth` | SELECT `tenants (id, name, status)` (policy `lookup_invitation_tenant`); the invitation and membership columns it already has | M1-8 (D-072) |
| `accept_invitation(token_hash, user_id)` | At most one row: `tenant_id`, `membership_id`. Locks the invitation, activates the membership, marks the invitation accepted and writes an audit entry, in one step. Returns no row unless the membership is invited with no user, the invitation is unused, not cancelled and not expired, the user is active, their email matches ignoring case, they are not in `platform_admins` and have no membership in that tenant (D-062, D-064). Invitation creation always gives the normal response, so nothing is revealed | `mc_auth` | SELECT (`id`, `tenant_id`, `membership_id`, `email`, `token_hash`, `expires_at`, `accepted_at`, `cancelled_at`) and UPDATE (`accepted_at`) on `invitations`; SELECT (`id`, `tenant_id`, `user_id`, `status`) and UPDATE (`user_id`, `status`, `updated_at`) on `memberships`; SELECT `users (id, email, status)`; SELECT `platform_admins (user_id)`; column INSERT on `audit_log`. From M1-9 the TES-admin check also reads `platform_admins.status` | M1 |
| `activate_platform_admin(user_id)` | At most one row. Changes a `platform_admins` row from `pending` to `active` only if the user has a password identity and a verified TOTP identity; writes an audit entry with no tenant | `mc_auth` only | SELECT `user_identities (user_id, kind, verified_at)`; SELECT and UPDATE (`status`, `activated_at`) on `platform_admins`; INSERT on `audit_log` | M1-9 |
| `tes_admin_email_in_use(email)` | `true` or `false` only: whether the email belongs to a user with a tenant membership, or has a pending (not accepted, not expired) invitation | `mc_admin_cli` only | SELECT `users (id, email)`; SELECT `memberships (user_id, contact_email, status)`; SELECT `invitations (email, accepted_at, expires_at)` (already granted) | M1-9 |
| `platform_invite_first_admin(tenant_id, display_name, email, contact_phone, token_hash, expires_at)` | At most one row: `membership_id`, `invitation_id`; no row when the tenant is not active or already has an active tenant admin. Refuses (42501) unless `app.user_id` is a TES admin, set from the signed-in session inside the platform transaction only. One call at a time per tenant (advisory lock). If an invited `tenant_admin` who has not accepted yet exists (re-send or corrected email), it is reused: its open invitation is cancelled and its name, email and phone are updated; if that person accepts at the same moment it raises 40001. Otherwise it inserts the invited staff membership and the `tenant_admin` role. Then it inserts the new invitation and writes an audit entry (`tenant.first_admin_invited` or `tenant.first_admin_reinvited`) | `mc_platform` only | SELECT `memberships (display_name, contact_email, contact_phone, kind, created_at)` in addition to the M1 columns; INSERT `memberships (id, tenant_id, display_name, contact_email, contact_phone, kind, created_by)`; UPDATE `memberships (display_name, contact_email, contact_phone)` only while invited with no user; SELECT `membership_roles (tenant_id, membership_id, role)`, INSERT `tenant_admin` staff roles only; INSERT `invitations (id, tenant_id, membership_id, email, token_hash, expires_at, created_by)` and UPDATE `cancelled_at` of open ones; INSERT on `audit_log`. Policies `lookup_first_admin_*` (migration `20261217140000_m1_10_first_admin`) | M1-10 |
| `platform_read_tenant_audit(tenant_id, reason)` | That tenant's audit rows; refuses unless `app.user_id` is set to a user in `platform_admins` (from M1-9: an active one) and a reason is given; first inserts an audit entry recording who read and why (D-040, D-064) | `mc_platform` | SELECT and column INSERT on `audit_log`; SELECT `platform_admins (user_id)` | M1 |
| `qr_resolve(token_hash)` | At most one row: `tenant_id`, `machine_id`; the API answers 404 unless the tenant is the session's | `mc_app` | SELECT `qr_lookup` | M2 |
| `qr_register(machine_id, token_hash, hint, reason)`, `qr_remove(machine_id, reason)` | — (use `app_tenant_id()`; a per-machine advisory lock; register revokes the active token, removes its `qr_lookup` row and inserts both new rows; remove needs a reason and revokes; D-077) | `mc_app` | SELECT `machines (id, tenant_id)`; INSERT and DELETE on `qr_lookup`; SELECT, INSERT and UPDATE (`revoked_at`, `revoked_reason`, `updated_at`, `version`) on `machine_qr_tokens` under the tenant-scoped policy | M2 |
| `public_machine_card(token_hash)` | At most one row: tenant name, service phone, logo storage key, model name; only for an active tenant and an approved machine | `mc_app` | SELECT `tenants (service_phone, logo_file_id)` besides the M1-8 columns, `machines (id, tenant_id, model_id, approval_status, lifecycle_status)`, `product_models (id, tenant_id, family, model, variant)`, `files (id, tenant_id, storage_key, upload_status, deleted_at)` | M2 |

Tests: each function returns at most one row (where stated) for a known hash and none for an unknown one; `mc_app` cannot SELECT `qr_lookup` or the identity tables; `PUBLIC` cannot execute any function; an inventory test lists every `SECURITY DEFINER` function with owner, `search_path` and grantees and fails on anything not in this table.

**Extra `mc_lookup` grants from D-060**, added with the functions above: SELECT `users (id, email)`; SELECT `user_identities (user_id, kind, verified_at)`; SELECT `platform_admins (user_id, status)`, UPDATE `platform_admins (status, activated_at)`; SELECT `memberships (contact_email)` in addition to the M1 columns; SELECT `membership_roles (tenant_id, membership_id, role)`; INSERT on `memberships`, `membership_roles`, `invitations`. Each comes with a matching `mc_lookup` row policy.

Ownership of a lookup function is handed to `mc_lookup` by `mc_owner`, which is granted `mc_lookup WITH INHERIT FALSE, SET TRUE` in the roles bootstrap. `mc_lookup` gets CREATE on the schema only for the moment of the change. Each function's privileges are set **before** the hand-over (create, revoke EXECUTE from PUBLIC, grant to its role, then change the owner); the grants move with the function. After the hand-over only the owner could change them (D-054, D-063). The default `REVOKE EXECUTE … FROM PUBLIC` is global (no `IN SCHEMA`), set first in the migration for `mc_owner` and `mc_lookup`, because a schema-level default cannot remove the global one. A migration that produces a "no privileges were granted" or "could be revoked" warning fails its test (D-063).

**Insert-only grants:** where a role can INSERT but not SELECT (`mc_platform` on manufacturers; `mc_app` and `mc_platform` on `auth_email_outbox`), the code generates IDs itself and inserts without `RETURNING`, because `RETURNING` needs SELECT. `memberships`, `audit_log` and `auth_email_outbox` rows are inserted only with `insertMembership()`, `insertAuditEntry()` and `queueAuthEmail()` (through `insertAuthEmail()`) in `apps/api/src/common/db/inserts.ts` and `src/common/auth-email`. Prisma would send `memberships.status`, `audit_log.at` and the outbox delivery columns, which no inserting role may set, and ESLint blocks Prisma `create`, `createMany`, `createManyAndReturn` and `upsert` on all three (D-066, D-069). For other insert-only tables, use a raw parameterised insert with a code-generated ID, or Prisma `createMany`, which returns only a count. Do not use `create()`, which reads the row back.

---

## 4. Access rules

### 4.1 Request pipeline (BRD 7.3)

1. **Session**: cookie → `sessions` (not revoked, within idle and absolute limits); MFA verified where required (section 8; from M6, D-071).
2. **Tenant**: `active_tenant_id` from the session only, never from request input. Tenant `active`, membership `active`. Customer memberships also need PORTAL active.
3. **Module**: endpoint declares its module(s) with `@RequireModule`, or `@Core()` for account, tenant-administration and platform endpoints; module and dependencies active (read on every request), else `403 MODULE_NOT_ENTITLED`. A route that declares neither is refused, and a test lists every route and fails on one (M1-10). Grace policy (D-015) checked here for writes on work orders opened before switch-off.
4. **Permission**: endpoint declares a permission; role → permission map in code; code checks permissions, never role names. TES admin permissions are a separate list with their own guard, granted from `platform_admins` only; a session is either a tenant session or a TES admin session, never both. Roles and statuses are read from the database on every request (D-068).
5. **Record scope**: `AccessScope` filters applied by every repository query (4.2, 4.3).
6. **Database**: `withTenant()` sets `app.tenant_id`; RLS is the safety net for step 2.

### 4.2 Record scope

| Who | Machines | Customers and sites | Tickets / work orders | Limits |
|---|---|---|---|---|
| Tenant admin, management, service manager, contract manager | All | All | All | AMC price: admin, management, contract manager only |
| Tenant engineer | Open work orders assigned to them, plus read-only for 90 days (setting) after their last job on the machine closes (D-034) | Those machines' | Visits assigned to them, and their tickets | Ends at once on deactivation |
| Distributor admin | Active link to their distributor | Of those machines, plus customers they created | On linked machines | No AMC price; only estimates they created |
| Distributor engineer | As tenant engineer, and only while the distributor's link is active | Of those machines | Assigned, on linked machines | As distributor admin; ends at once when the link ends |
| Customer admin | Their customer is the **current** owner or operator | Own customer, all sites | On their machines; customer-visible updates only; work orders only as a visit summary inside the ticket | No internal notes or costs; only estimates issued to their customer; approves only while their customer is the payer; never AMC price |
| Customer user | As customer admin; if site-limited, only machines at those sites of their own customer, so no operated machines | Their sites | As above | Approval: issued to their customer + `can_approve_estimates` + site access; when the payer is the operator, only unrestricted users with the permission |
| TES platform admin | None | None | None | Tenants, modules and file controls only, through the platform service |

- A distributor change ends the old link at once; the new distributor sees full history.
- An owner or operator transfer applies at `effective_at`; the previous owner or operator then sees nothing of the machine. A payer change withdraws pending estimates; approved ones stay with the approving customer.
- **After a transfer (D-051)**, customer scope uses the customer stored on each record, not only the machine's current owner: tickets, attachments and timeline entries are visible to a customer only if their `customer_id` is that customer, or (for attachments and timeline entries) it is NULL. The new owner or operator also sees the **service summary** of earlier records: timeline entries marked `in_service_summary` (dates, work done, parts, coverage), never the previous customer's messages, contacts, photos, estimates or feedback. Earlier documents stay visible only where staff set `kept_after_transfer`. Warranty stays with the machine. An AMC does not move: its machine row goes to `transfer_review = pending`, and the coverage check returns "pending review" until the contract manager keeps or ends it. Operator changes follow the same rules.
- A customer admin who limits a user to sites sees a warning that the user will not see machines the company operates but does not own.
- Out-of-scope records return **404**, not 403.

### 4.3 Scope by endpoint group

`AccessScope` exposes one filter per record type; every repository query uses it. Each endpoint group has tests for other tenant, other distributor, other customer and site-limited user; machine, ticket, document and estimate groups also for owner, operator, previous owner, non-paying customer, operator users with and without site limits, payer change, and engineer after the 90-day window.

| Endpoint group | Distributor users | Engineers | Customer users |
|---|---|---|---|
| `/machines`, `/machines/{id}/*`, `/machines/by-qr/{token}`, `/coverage/check`, `/machines/{id}/coverage` | `scope.machines`: active link | `scope.machines`: assigned or within window (distributor engineers also linked) | `scope.machines`: current owner/operator, site limits |
| `/customers`, sites, contacts, relationships | `scope.customers`: customers of linked machines + created by them | Customers of their machines, read-only | Own customer only |
| `/tickets`, `/tickets/{id}/*` | Tickets on linked machines | Tickets with a visit assigned to them | Tickets on their machines; `customer` updates only |
| `/work-orders`, `/visits`, checklist, parts used | On linked machines | Assigned to them | No access (visit summary shown in ticket) |
| `/estimates`, `/work-orders/{id}/estimates` | `created_by_distributor_id` = theirs | Estimates on their assigned work orders | `issued_to_customer_id` = theirs; approval rules above |
| `/installations`, `/machines/{id}/dispatch` | On linked machines | Assigned | No access (certificate via machine documents) |
| `/warranty-claims` | On linked machines, read-only | No access | No access (status shown on ticket) |
| `/amc-contracts`, ledger | Contracts covering a linked machine; only linked machines listed; no price | No access | Own contracts; no price |
| `/warranty-plans`, `/amc-renewals`, `/sla-policies`, `/calendars` | No access | No access | No access |
| Catalogue (`/manufacturers`, `/models`, `/parts`, `/failure-categories`, `/reading-parameters`, `/checklist-templates`) | Read | Read | Model shown only through their machines |
| `/maintenance/due`, `/maintenance-plans` | Due items on linked machines; plans read-only | Due items on assigned machines | Schedule of their machines (through machine page) |
| `/files/{id}` | Scope of the owning record + file rules (section 7) | Same | Same, only after M5 step (d), plus system-generated PDFs |
| `/memberships`, `/memberships/{id}/invite` | Own distributor's memberships (distributor admin) | No access | Own customer's memberships (customer admin) |
| `/teams`, `/org-units`, `/distributors`, `/tenant/*`, `/audit`, `/imports/*`, `/exports/*` | No access | No access | No access |
| `/dashboards/*` | No access in V1 | No access | No access |
| `/notifications` | Own only | Own only | Own only |

---

## 5. API

REST under `/api/v1`. OpenAPI generated from the Zod schemas in `packages/shared`, which the web app also uses. **No endpoint takes an invitation, reset or email-change token in its path or query string:** links carry the token in the URL fragment, and the page sends it in a POST body, so tokens never reach server, proxy or browser-history logs. Cursor pagination; `If-Match` with `version` on updates; `Idempotency-Key` accepted on POSTs. Customer and machine payloads include `externalIds` (system and ID), stored in `external_id_map` (FR-CUS-005).

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/sign-in`, `/auth/mfa/verify`, `/auth/mfa/setup`, `/auth/sign-out`, `/auth/switch-tenant`, `/auth/reauthenticate`, `/auth/password/forgot`, `/auth/password/reset`, `/auth/password/change`, `/auth/email/change` and `/auth/email/confirm` (M6, D-072), `/auth/invitations/inspect`, `/auth/invitations/accept`; `GET /auth/me`, `/auth/sessions`; `DELETE /auth/sessions/{id}` |
| Public | `GET /public/qr/{token}` |
| Platform | `GET/POST /platform/tenants` (the browser sends the new tenant's ID; a repeated request returns `created: false` and adds nothing), `GET /platform/tenants/{id}`, `PATCH /platform/tenants/{id}` (status with a reason and `version`), `POST /platform/tenants/{id}/first-admin` (re-send or correct the first admin's invitation; 202; 5 per tenant per hour; 409 when the tenant is suspended, has an active admin, or the person accepted at that moment), `PUT /platform/tenants/{id}/modules/{code}` (`{state}`; V1 modules only; dependency rules, 409 naming the blocking module), `PUT /platform/tenants/{id}/file-controls/{step}`, `DELETE /platform/tenants/{id}/quarantine/{fileId}`, `GET/PATCH /platform/settings`, `GET /platform/audit` (filters `from`, `to`, `actor`, `action`, paging), `POST /platform/tenants/{id}/audit` (a tenant's audit with a `reason`, recorded in that tenant's audit first; M1-12, D-076) |
| Tenant admin | `GET/PATCH /tenant`, `/tenant/settings`; `GET /tenant/modules`, `/tenant/file-controls`; `GET/POST/PATCH /org-units`, `/teams`, `/distributors`, `/memberships`; `POST /memberships` (adds a person and sends the invitation in one transaction; browser-sent ID), `GET /memberships` (state, search, filters, paging), `PUT /memberships/{id}/roles`, `POST /memberships/{id}/suspend`, `/reactivate` (tenant admin only), `/cancel-invitation`, `PUT /teams/{id}/members` (M1-11, D-075); `POST /memberships/{id}/invite` (creates or re-sends; 202 whether or not the email has an account, but missing permission, a membership outside the caller's scope (404), an active membership (409) and more than 5 sends per membership per hour (429) keep their normal errors: D-072); `GET /audit` (own tenant; filters `from`, `to`, `actor`, `action`, paging; names, not IDs; read only, M1-12) |
| Customers | `GET/POST /customers` (POST adds the customer with its sites and contacts in one step; browser-made IDs: M2-4), `GET /customers/gstin-check` (how many customers use a GSTIN, D-077), `PUT /customers/{id}/external-ids`, `PATCH /contacts/{id}`, `GET/PATCH /customers/{id}`, `GET/POST /customers/{id}/sites`, `PATCH /sites/{id}`, `GET/POST /customers/{id}/contacts`, `PATCH /contacts/{id}`, `GET/POST /customers/{id}/relationships`, `DELETE /relationships/{id}`, `POST /imports/customers`, `POST /imports/{id}/commit`, `GET /exports/customers` |
| Catalogue | `GET/POST/PATCH /manufacturers`, `/models` (`GET /models/{id}` with its components), `POST /models/{id}/components`, `PATCH /components/{id}`, `GET/POST/PATCH /reading-parameters` (M2-3: browser-made IDs; nothing deleted, records made inactive; a model's manufacturer and a parameter's code never change), `/models/{id}/components`, `/parts`, `/failure-categories`, `/reading-parameters`, `/checklist-templates` |
| Machines | `GET/POST /machines`, `GET/PATCH /machines/{id}`; `POST /machines/{id}/approve`, `/reject`, `/resubmit` (M2-6, D-078), `/transfer`, `/operator`, `/paying-customer`, `/distributor`, `/replace`, `/retire`, `/qr`; `GET/POST /machines/{id}/components`, `PATCH /machine-components/{id}`; `GET/PUT /machines/{id}/configuration`; `GET /machines/{id}/timeline`, `/qr/label.pdf`; `GET/POST /machines/{id}/attachments`, `PATCH /machines/{id}/attachments/{attachmentId}` (M2-6; components and configuration are also returned by `GET /machines/{id}`); `GET /machines/{id}/ownership`, `GET /ownership-changes`, `POST /ownership-changes/{id}/cancel` (M2-7, D-079; the operator and payer change only through `/operator` and `/paying-customer`); `GET/POST /machines/{id}/readings`; `PATCH /readings/{id}`; `GET /readings` (waiting for review, M2-8, D-080); `GET /machines/by-qr/{token}`; `POST /imports/machines`; `GET /exports/machines` |
| Files | `POST /files` (signed upload link for the file host; type, extension and the tenant's size limit checked; browser-made ID), `POST /files/{id}/complete` (size and content checked by magic bytes, SHA-256 stored; a mismatch removes the object), `GET /files/{id}` (signed download, scope and scan checked; documents downloaded, photos shown); model documents: `GET/POST /models/{id}/attachments`, `PATCH /attachments/{id}` (M2-5) |
| Installation | `GET/POST /machines/{id}/dispatch`, `PATCH /dispatch/{id}`, `GET/POST /installations`, `GET/PATCH /installations/{id}`, `POST /installations/{id}/sign-off` |
| Coverage | `GET/POST/PATCH /warranty-plans`; `GET /machines/{id}/coverage`; `POST /coverage/check`; `GET/POST /warranty-claims`; `POST /warranty-claims/{id}/decision`; `GET/POST/PATCH /amc-contracts`; `POST /amc-contracts/{id}/activate`, `/ledger-corrections`, `/renew`, `/renewal-enquiry`; `GET /amc-contracts/{id}/ledger`; `GET /amc-renewals` |
| Service | `GET/POST /tickets`; `GET/PATCH /tickets/{id}`; `POST /tickets/{id}/updates`, `/hold`, `/resume`, `/assign`, `/priority`, `/escalate`, `/coverage-override`, `/resolve`, `/close`, `/reopen`, `/cancel`, `/links`, `/feedback`; `GET/POST/PATCH /sla-policies`, `/calendars` |
| Work orders | `GET /work-orders`; `GET/PATCH /work-orders/{id}`; `POST /work-orders/{id}/visits`; `PATCH /visits/{id}`; `PUT /work-orders/{id}/checklist`; `POST /work-orders/{id}/parts-used`, `/complete`, `/report`, `/chargeable-override`, `/ready-for-invoicing` |
| Estimates | `POST /work-orders/{id}/estimates`; `PATCH /estimates/{id}`; `POST /estimates/{id}/share`, `/decision`, `/revise` |
| Maintenance | `GET/POST/PATCH /maintenance-plans`; `POST /maintenance-plans/{id}/apply`; `GET /maintenance/due` |
| Notifications | `GET /notifications`; `POST /notifications/{id}/read`; `GET/PATCH /notification-templates`, `/notification-rules` |
| Reports | `GET /dashboards/{service|maintenance|warranty|amc}`; `GET /exports/{report}.csv` |

---

## 6. Background jobs

All jobs carry `tenant_id`, run inside `withTenant()` and are safe to run twice. Jobs that work across tenants first list active tenants with `mc_platform`, then enqueue one job per tenant. SLA and due-date logic are pure functions taking `now` as input.

| Job | Process | Trigger | Idempotency |
|---|---|---|---|
| Outbox dispatcher | Worker (`mc_dispatch`) | Polls new event IDs; enqueues per event with its tenant | `processed_at` |
| Send sign-in email | Worker (`mc_auth`), global `auth-email` queue with no tenant; jobs carry only the row ID | New `auth_email_outbox` row (job added after commit); a sweep every minute queues due rows | Claim, send outside any transaction, record only while the claim holds (D-069). Retries by `next_attempt_at` only, never BullMQ's: 30 s doubling to 30 min, 8 attempts; permanent rejection fails at once; expiry job every 5 minutes. Failures logged without token or address. At least once |
| Send notification | Worker | Outbox / rules | `dedupe_key`; retries with backoff, attempts recorded |
| SLA scan | Worker | Every minute, per tenant | `ticket_sla_alerts` unique key |
| Maintenance scheduler | Worker | Daily, and after each reading | `maintenance_due.due_key` |
| Overdue maintenance reminders and escalation | Worker | Daily | `overdue_reminded_at`, `escalated_at` (after the escalation days setting) |
| Clear expired sign-in email tokens | Worker (`mc_auth`) | Every few minutes | Sets `payload_enc` to NULL where `token_expires_at` has passed; repeatable |
| Installation reminders (from M4, when notifications exist) | Worker | Daily | Dedupe key per job and planned date |
| Warranty expiry reminders (from M4) | Worker | Daily (days before expiry, setting) | Dedupe key per warranty and offset |
| AMC renewal reminders (from M4) | Worker | Daily (90/60/30/7, setting) | `reminders_sent` |
| Warranty and AMC expiry status | Worker | Daily | Transition only if still active |
| Apply transfers and payer reset (M2-7, D-079) | Worker (`mc_platform` to list tenants, then `mc_app` per tenant) | Every hour, one job per tenant | `applied_at`; under the machine lock; a change the machine no longer fits is cancelled for review |
| CSV import dry run (M2-10, D-082) | Worker, `imports` queue, job per batch with its tenant | User request | Only a `validating` batch, under its row lock; the commit is a request, once, under the same lock |
| Scan file (M5) | Worker | After upload; retried while scanner is down | Transition only from `pending` |
| Back-scan existing files (M5 b) | Worker | Once | Only `not_scanned` files |
| Convert customer photo (M5) | Worker | After clean scan | Skipped if converted file exists |
| Render PDF | PDF worker | Outbox | One `generated_documents` row per kind, work order, revision |

**PDF worker (D-022):** own process; concurrency 2, timeout 30 s, 3 retries (settings); user text escaped; JavaScript disabled; outside network requests blocked (images and fonts inlined); fonts bundled with the ₹ glyph. Tests: rupee symbol, long tables across pages with repeated headers, script and HTML in user text shown as text.

---

## 7. Files

### 7.1 Upload rules (from M2, every file)

| Rule | Detail |
|---|---|
| Who uploads | Tenant staff, distributor users and engineers. Customers only after M5 step (d) |
| Allowed types | Staff: JPEG, PNG, WebP, PDF, CSV (import); HEIC only from M5, when conversion exists, so every staff photo is viewable from M2 (D-052). Customers (from M5): JPEG, PNG, HEIC photos only. Checked by content (magic bytes) and extension |
| Limits | Size per type, and photos per customer request, all settings (defaults: 10 MB image, 25 MB PDF, 20 MB CSV, 5 photos) |
| Storage | Private bucket; random keys under the tenant prefix; original name only in the database |
| Upload | Signed URL, short expiry, fixed type and size; content verified before `stored` |
| Download | Scope check, then a signed URL valid for minutes, on the S3 host name the reverse proxy exposes for signed links (9), so it works from a phone outside the office. PDFs and other documents always downloaded (`Content-Disposition: attachment`); photos may be previewed |

### 7.2 Before M5 (D-030)

Files are `not_scanned`, labelled "Not scanned yet". Only signed-in tenant staff, distributor users and engineers can open them, within normal access. Customers cannot.

### 7.3 M5 order (D-031)

`tenant_file_controls` refuses a step until the one before is done. Tenant admins see the steps read-only; only TES admins change them.

| Step | Action | Guard | Test |
|---|---|---|---|
| a | Scanner on for new uploads: new files start `pending`, ClamAV scans them | — | New upload goes `pending` → `clean`; EICAR goes to `infected` |
| b | Scan all existing files | Requires (a) | Every `not_scanned` file reaches a final status; none left |
| c | "Only clean files" rule on for everyone | Requires (b) complete | `pending`, `failed`, `infected` files cannot be opened by anyone; `clean` and `not_required` can |
| d | Customer access to files and customer photo uploads | Requires (c) | Customer upload refused before (d), accepted after; customer can open a clean file only after (d) |

### 7.4 Scan results and generated files

- Scanner down: files stay `pending` and are retried; the service request is still saved.
- Failed scan: access blocked, object moved to a quarantine prefix, never deleted automatically. Record and history kept; only the tenant admin is notified. The uploader sees "This file was blocked for safety. Please upload a different file." Deletion only by a TES admin at the tenant admin's written request, audited (D-032).
- Customer photos: after a clean scan the worker writes a **new JPEG** with orientation applied and all metadata (including location) removed. Only the converted file is served.
- MachineCare PDFs: origin `system`, scan status `not_required`, labelled "System generated"; available to customers with access. Only the PDF worker can create `system` files.
- Before M2 closes: signed upload and download tested on the on-premises staging server over HTTPS, from a phone on mobile internet (D-074). Before M5 closes: a customer raises a request with a photo; the EICAR test file is blocked.

---

## 8. Security

### 8.1 Sign-in and sessions (D-001, D-036, D-038)

| Rule | Detail |
|---|---|
| Credentials | Argon2id password hashes and AES-256-GCM-encrypted TOTP secrets in `user_identities`. No own cryptography |
| Session cookie | Random 256-bit token, stored hashed, in `__Host-mc_session`; a device cookie `__Host-mc_device` (400 days). Both `Secure`, `HttpOnly`, `SameSite=Lax`, `Path=/`. Every state-changing request, sign-in included, must carry `Origin` equal to `APP_URL`. Sign-in always makes a new token and ends the browser's earlier session; re-authentication rotates it (D-070) |
| Session limits (platform settings) | TES admins and tenant admins: 12 h idle, 7 days maximum. Everyone else: 7 days idle, 30 days maximum. The strictest limit across all the user's active roles and memberships applies; recalculated on sign-in, tenant switch and role change |
| MFA | Required for TES and tenant admins, optional for others. Asked on a new device and every 30 days on a known one. **Built at the start of M6 (task M1-7, D-071), and enforced before any production use or real customer data.** Until then admins sign in without MFA only in local, test and ci, or on staging with `ALLOW_ADMIN_WITHOUT_MFA=true` (warning at start-up); never in production, where that setting stops the app from starting |
| MFA recovery (D-050) | Ten one-time recovery codes, shown once, stored hashed. A TES admin can reset a tenant admin's MFA after an identity check, with a reason and an audit entry. A TES admin's MFA reset needs a second TES admin to approve; when only one active TES admin exists, the TES admin command (8.3) is the only way to reset it. Other users use recovery codes, otherwise the TES-admin reset. Every MFA reset ends all the user's sessions and emails the user |
| Separation | Identity tables are reachable only through `mc_auth` (D-048); tenant screens show `memberships.display_name` and `contact_email` |
| Re-authentication | Password asked again (valid 5 minutes) before changing email, password or MFA |
| Email change | The new address must be confirmed through a link before it becomes active; the old address is notified of the change at once (D-038) **Built in M6 (M1-8b, D-072)**; until then the email on My account is read-only |
| Ending sessions | Password change or user deactivation revokes all sessions at once. Deactivating a membership ends access to that tenant at once |
| Session list | Users see their active sessions and can sign out of any of them |

### 8.2 Passwords and abuse limits (D-037, D-038)

| Rule | Detail |
|---|---|
| Same failure for everyone (D-070) | An unknown email, a wrong password, a deactivated user and a user without a password get the same response after one Argon2 check (a dummy hash when there is none). At most 4 checks run at once per process |
| Passwords | At least 12 characters, up to 256; pasting and password managers allowed; no complexity rules or forced rotation |
| Breach check | Only the first 5 characters of the SHA-1 hash are sent to the Pwned Passwords range API; matching is local. If unavailable, the password is allowed and the event logged |
| Rate limits | Sign-in, re-authentication, password change, password reset and (from M6) MFA verification are limited per failure key and per IP address, with locks that grow but never pass 15 minutes. Counters in Redis via `rate-limiter-flexible`; if Redis is down, an in-memory limiter takes over in each process. Limits are never switched off. Failed attempts for existing accounts are audited. Failures for unknown emails are limited but not audited. Only failed passwords count. The failure key is the browser's known device when its device cookie belongs to the user (from an earlier successful sign-in), otherwise the account (a hash of the normalised email); so an account lock caused by someone else never shuts the user out of their own browser. Limits (platform setting `signInLimits`): 5 failures per failure key and 50 per IP address (IPv6: per /64) in 15 minutes; locks of 5, 10, then 15 minutes. Client addresses come from `X-Forwarded-For` only when the connecting address is in `TRUSTED_PROXIES`, which must be set on staging and production (`none` allowed) (D-070) |
| Password reset | Same 202 after the same minimum time (600 ms) whether the email is known, unknown or deactivated; over the per-account limit (3 per hour) the same 202 and nothing sent; over the per-IP limit (20 per hour) `RATE_LIMITED`. A new request cancels the older link. Links work once (also for two requests at once) and expire after 30 minutes (platform setting). A refused new password keeps the link; the breached-password check runs outside transactions. A completed reset ends every session, cancels open resets and clears the sign-in failure count, and does not sign the user in. Reset requests never cause a sign-in lock (D-072) |
| Tokens at rest (D-049) | Reset, invitation and email-change tokens are stored only as hashes. The raw token exists only encrypted in `auth_email_outbox`, is sent through a separate global `auth-email` queue whose jobs carry only the row ID, and is removed after sending, on expiry and on final failure. Links carry the token in the URL fragment, which browsers never send to a server. `mc_auth` writes sign-in audit events with no tenant |
| Sign-in email delivery (D-069) | **At least once.** A worker that crashes after sending but before recording leaves the row claimed; when the 2-minute claim runs out, the row is sent again. The same link can therefore arrive twice. That is safe, because every link works once and a used or expired link is refused |
| Auth email keyring (D-069) | `AUTH_EMAIL_KEYS` = `<id>:<base64 32 bytes>[,…]`, separate from the MFA key, from the secrets files on the server (9) and given only to the API and worker. The first key encrypts and every key decrypts. Each row stores `payload_key_id`, and the row's ID, kind and address are authenticated data, so a copied payload cannot be read. The API and worker refuse to start on a bad keyring; the error names the variable, never a key |
| Staging data (D-071) | Demo data only, never real customer data; the real pilot machine list is imported only in M6, after MFA is enforced |
| Planned key rotation | (1) Deploy with `new,old`. (2) Wait until `SELECT count(*) FROM app.auth_email_outbox WHERE payload_key_id = 'old' AND payload_enc IS NOT NULL` is 0, which takes at most the longest link lifetime. (3) Deploy with `new` only. Nothing is re-encrypted |
| Emergency key rotation (key exposed) | Run in this order; the command that does it is built in M1-8b (M6, D-072). (1) Deploy with a new first key, so no new row uses the old one. (2) Clear every payload under the old key and mark those rows failed (as `mc_auth`). (3) Cancel every unused password reset, email-change request and pending invitation, **including those whose emails were already sent**: old database backups can hold their encrypted payloads, and the exposed key would open them. Resets and email changes: set `cancelled_at = now()` where still open. Invitations: set `cancelled_at = now()` where not accepted. (4) Remove the old key and deploy. (5) Audit the action (no tenant) and tell tenant admins to re-send invitations; users request new reset links. Stored tokens are hashes, so a database copy without the key exposes nothing |
| Invitations | Same response whether or not the email already has an account (D-012, D-072). Links expire after 7 days (tenant setting) and re-sending cancels the old link. A new person sets a name and password; creating the user and accepting are one transaction, rolled back if `accept_invitation` returns no row. An existing user must be signed in as the invited email; the link alone never opens an account; someone signed in with another account is told so. Failed link tokens (inspect, accept, reset) are counted per IP address. Links carry the token in the URL fragment; the page removes it from the address bar and posts it |

### 8.3 TES admin command (D-058)

TES admins are added and removed only by one server command, run on a server by a person with operations access. It connects as `mc_admin_cli`, a role the running app never uses.

| Action | Rule |
|---|---|
| Add (first and later) | Needs email, name, reason, approver and who is running it. When active TES admins exist, the approver must be one of them and not the person being added. First calls `tes_admin_email_in_use`; if `true`, it refuses. It never links to an existing tenant user. Creates the user and a **pending** `platform_admins` row, then sends a one-time set-up link through `auth_email_outbox` |
| Activation | The row becomes `active` only through `activate_platform_admin`, called by the sign-in flow after the person has set a password and verified MFA (D-060) |
| Set-up link | Expires after 30 minutes (platform setting); works once. Running the command again for the same person cancels the old link. The person sets their own password and must set up MFA before using anything |
| Output | Never prints or logs the link, token or password. If the email fails, the command says so and can be run again |
| Remove | Deactivates the TES admin and ends all their sessions. Refuses to remove the last active TES admin |
| Sole-admin MFA reset | When only one active TES admin exists and they have lost both MFA and recovery codes, the command can reset their MFA, with a reason. All sessions end |
| Every use | Audited (no tenant) with who ran it (required option), approver and reason; all other active TES admins are emailed |
| Pending admins | Status `pending` until password and MFA are both set; the command can cancel a pending admin. A normal password reset for a pending TES admin sends nothing, with the usual response |
| Separate accounts | Refuses an email that already has a tenant membership or a pending invitation; a TES admin can never be given a tenant membership |
| Email result | Waits up to 60 seconds and reports sent, failed or still queued; never shows the link |
| Role | `mc_admin_cli`: every grant listed in the M1-9 SQL review; no access to tenant business data; its password stored separately from the app's secrets |

Rule for go-live: at least two active TES admins before the pilot goes live (M6).

Built in task M1-9, at the start of M6 after MFA (D-071). Until then, local development and tests use a seeded TES admin (M1-5 seed), and the seed refuses to run outside local and test databases.

Tests: first admin; later admin; self-approval refused; inactive approver refused; expired and reused link refused; last admin cannot be removed; activation refused without password or verified MFA; an email with a tenant membership or pending invitation is refused; a TES admin cannot accept a tenant invitation; `mc_app`, `mc_auth`, `mc_platform`, `mc_dispatch` cannot add, deactivate or edit `platform_admins`.

### 8.4 Other controls

- Tenant isolation at three layers: session-derived tenant, `AccessScope`, row-level security (BRD 15).
- Secrets (database passwords, MFA and auth-email encryption keys, S3 and SMTP credentials) come from the environment, filled on the server from files readable only by the service account (9); never committed. An offline copy of the encryption keys is kept apart from the server. `.env` is git-ignored and denied to Claude Code.
- HTTPS at the reverse proxy for everything from outside; the server's disks are encrypted, so the database, files and backups are encrypted at rest (9).
- Input validated with shared Zod schemas; output shaped per permission (for example AMC price).
- Security headers on the web app: Content-Security-Policy, `X-Content-Type-Options`, `Referrer-Policy`, frame blocking.
- Audit entries for changes to contracts, coverage, access, configuration and service records, with reason where given.
- M6 security test as in D-029.

---

## 9. Deployment and operations

| Item | Design |
|---|---|
| Hosting (D-074) | **On premises, no AWS.** Assumed until confirmed (status, T6 to T11): one Linux server run by TES, hosting all tenants. Production and staging are separate machines |
| Environments | Local (Docker Compose), staging and production |
| Staging (D-071, D-074) | A separate virtual machine or server with its own database, secrets and storage. **Demo data only, never real customer data.** Used to show and test releases. Admins may sign in without MFA there only when `ALLOW_ADMIN_WITHOUT_MFA=true`. The seed refuses to run on staging; how staging gets its first users is decided with the first staging deployment in M2 (status, T5) |
| Containers | `api`, `worker`, `pdf-worker` (all from `apps/api`), `web` (static build), PostgreSQL, Redis, SeaweedFS, ClamAV (from M5), and one reverse proxy. **The reverse proxy is the only service open to the internet**, with HTTPS (certificate renewed automatically). PostgreSQL, Redis, the SeaweedFS admin and filer ports and the workers are never exposed; they listen on an internal network only. `TRUSTED_PROXIES` is the proxy's address |
| Signed file links (D-074) | The proxy exposes only the SeaweedFS S3 endpoint, on its own host name (for example `files.<domain>`), so signed upload and download links work from a phone outside the office. Listing a bucket and anonymous access are refused there; only requests with a valid signature pass |
| Worker connections (M2-7, D-079) | The `worker` container gets three database connection settings: `DATABASE_URL` (`mc_app`: the ownership job's work inside each tenant), `DATABASE_AUTH_URL` (`mc_auth`: sign-in emails) and `DATABASE_PLATFORM_URL` (`mc_platform`: listing active tenants for the hourly sweep), each from the secrets files. Plus `REDIS_URL`, `AUTH_EMAIL_KEYS`, `SMTP_*`, `EMAIL_FROM`, `APP_URL`, and from M2-10 the storage settings (`S3_ENDPOINT`, `S3_REGION`, `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`), because import dry runs read the uploaded file. It never gets `mc_owner` |
| Data services | Self-managed PostgreSQL 18; Redis; SeaweedFS (pinned) through standard S3 calls only; an SMTP server set in the environment (`SMTP_HOST`, `SMTP_PORT`, `SMTP_TLS`, `SMTP_FROM`; login `SMTP_USER` and `SMTP_PASSWORD` from the secrets files `smtp_user` and `smtp_password`). Outside local, test and CI: STARTTLS or implicit TLS with the certificate verified, and `SMTP_FROM` required; the login never appears in a log or an error (D-086). Local Mailpit requires the login from `.env`; ClamAV container from M5 |
| Secrets | Files on the server readable only by the service account (mode 0600), passed to the containers as environment variables; never committed. The encryption keys (MFA, `AUTH_EMAIL_KEYS`) also have an offline copy kept apart from the server, so backups stay readable if the server is lost |
| Migrations | Prisma migrations plus SQL for RLS, roles and functions; run by `mc_owner` before the new release starts. One migration per milestone's tables, SQL reviewed before it is run. Data migrations loop over tenants and set `app.tenant_id` per tenant (D-045). Applied migrations are never edited |
| Backups (D-074) | pgBackRest with continuous WAL archiving (at most 15 minutes of data lost, BRD 14 RPO) and daily full or differential backups; daily backups of the SeaweedFS files; all backups encrypted; one copy on another machine and one at another location (T10). An alert is sent when a backup fails. **M6 proves a full restore on a different machine within 4 hours** (BRD 14 RTO) |
| Server basics (D-074) | Disk encryption; automatic security updates; firewall that allows only the proxy's HTTPS port from outside (and SSH from named admin addresses); named admin accounts with SSH keys, no shared or password logins; alerts for disk space, stopped services and failed backups; time sync; UPS |
| Observability | Structured JSON logs (`nestjs-pino`) with request ID and tenant ID, no secrets or personal data in logs; health endpoints for each process; queue depth and failed-job alerts; the server alerts above |
| Local development | Docker Compose with PostgreSQL (127.0.0.1:54320), Redis (127.0.0.1:63790), SeaweedFS (127.0.0.1:8333) and Mailpit (127.0.0.1:1025, 8025); ClamAV from M5. Every port on 127.0.0.1 only. Secrets only in the git-ignored `.env`, created by `pnpm setup:local` (D-065) |
| CI | GitHub Actions (`.github/workflows/ci.yml`) on every push and pull request: Ubuntu, pinned Node and pnpm, frozen lockfile, temporary secrets from `pnpm setup:local`, PostgreSQL and Redis from the same `docker-compose.yml`, `migrate deploy`, `pnpm check`, `pnpm test:db`, then the M1-4 isolation test ten times. Read-only token, 30-minute limit, actions pinned to commit hashes. `pnpm test:db` fails, never skips, when the database is unreachable (M1-3) |

### 9.1 Database bootstrap on premises (D-074)

PostgreSQL 18 is self-managed on the server. The bootstrap is our roles script for servers, `deploy/postgres/roles-server.sql` (M2-13, D-085), run **once per environment** (staging, production) by a PostgreSQL superuser that the app never uses, on the first start of an empty data volume. Its roles and `machinecare` database are the same as in the local `docker/postgres/roles.sql`, without the test and shadow databases; the migrations already run as `mc_owner`, which is not a superuser, locally and in CI, so they need nothing more.

| Step | On the server |
|---|---|
| Roles | `CREATE ROLE mc_owner … mc_lookup … NOSUPERUSER NOBYPASSRLS` and `GRANT mc_lookup TO mc_owner WITH INHERIT FALSE, SET TRUE`, from the roles script. `mc_admin_cli` is added in M1-9 the same way |
| Database | `CREATE DATABASE machinecare OWNER mc_owner`; `REVOKE ALL ON DATABASE … FROM PUBLIC`; `GRANT CONNECT … TO mc_app, mc_auth, mc_platform, mc_dispatch` |
| Migration section 0 | No change: `citext`, `REVOKE ALL ON SCHEMA public FROM PUBLIC`, `CREATE SCHEMA app`, run by `mc_owner` |
| Test and shadow databases | **Not created on the server.** `machinecare_test` and `machinecare_shadow` exist only locally and in CI. No server role gets `CREATEDB` |
| Passwords | From the secrets files (9), passed to the script as psql variables (`:'name'`, D-065); never typed on a command line or stored in shell history |
| Connections | PostgreSQL listens on the internal network only; the app connects as its own roles, never as the superuser. `pg_hba.conf` allows only the app containers and the backup host, with `scram-sha-256` |

The superuser is used only for this bootstrap, for pgBackRest and for break-glass work; it is never an application connection, and its use is recorded. Before the first staging deployment (M2), run the script there and confirm that role attributes, memberships and grants match what `privileges.db.test.ts` checks locally. The database tests themselves never connect to a server (the test guard allows only local `machinecare_test`).

---

## 10. Screens

One React app, four areas. Engineer and customer areas phone-first; staff responsive. Mantine behind our shared components; Mantine directly only for layout (D-021).

**Design system (D-087).** Design tokens in one file (`apps/web/src/components/tokens.css`): neutral greys, one accent (blue), success, warning and danger; the Inter font, self-hosted (`@fontsource-variable/inter`, no outside font service); spacing on an 8-pixel grid; radius, shadows and borders; light mode, with dark-mode values prepared. The shared components read only the tokens: the layout (sidebar grouped by area with the tenant's logo or initials, collapsible; top bar with search box, organisation switcher, user menu and sign out), page header (breadcrumbs, title with status, actions), data table (sticky header, sorting, filter chips, paging, row actions, loading placeholders, empty state; cards on a phone), status badge (one colour meaning: success done, info in progress, warning needs action, danger refused or failed, neutral ended), panel, card, form section, detail list, confirmation dialog, toast messages and stat card. On a phone (390 pixels) a page's main actions sit in a bar at the bottom and tap targets are at least 44 pixels. Every journey runs axe (`@axe-core/playwright`, WCAG 2.1 A and AA); no serious or critical issue may remain. The public QR card keeps its plain layout.

| Area | Screens |
|---|---|
| Access | Sign in · MFA set-up / verify · Choose tenant · Accept invitation · Forgot / reset password · Confirm email change · My account (password, email, MFA, active sessions) · Public QR card |
| Staff home | Role queue: new tickets, SLA at risk, escalated tickets, unassigned work, estimates awaiting customer, machines awaiting approval, claims to decide, overdue maintenance, AMCs expiring, quarantined files (tenant admin) |
| Customers | List · Detail (sites, contacts, relationships, machines) · Customer and site forms · Import (upload → dry run → commit) |
| Machines | List with filters · **Machine passport** (status, coverage, next maintenance, open tickets and next action first; tabs: timeline, details and configuration, components, documents, contracts, service, maintenance, readings) · Register · Transfer / operator / payer / distributor · Replace / retire · Approve / reject · QR label · Import |
| Installation | List · Installation job (dispatch and delivery evidence, readiness, plan, checklist, photos, sign-off, certificate) |
| Coverage | Warranty plans · Claims · AMC contracts · AMC contract (machines, ledger, renewal) · Renewal pipeline |
| Service | Ticket queue · Ticket (SLA clocks, coverage explanation, conversation, holds, escalation, work orders, estimates, claims) · New ticket (phone/email) · Work order · Estimate editor and decision · Engineer schedule |
| Maintenance | Plans · Due and overdue |
| Dashboards | Service · Maintenance · Warranty · AMC, each with export |
| Settings | Company and branding · Users and invitations (site-limit warning) · Teams · Distributors · Org units · SLA policies, calendars, holidays · Estimate and tax · Numbering · Notification templates and rules · Catalogue · Modules (read-only) · File controls (read-only) · Audit log |
| Engineer | My jobs · Job (machine card, history, checklist, readings, diagnosis, parts used, photos, estimate, customer acknowledgement) · Scan QR · Record reading / inspection |
| Customer | My machines (list + scan) · Machine (coverage, documents, maintenance, history) · Raise request (preferred visit time; photos from M5) · My requests (track, approve estimate if issued to them, acknowledge report, feedback) · AMC renewal enquiry · Users and sites (customer admin) · Notifications |
| TES admin | Tenants · Create tenant (first admin; default manufacturer added from M2) · Tenant modules · File controls (M5 steps) · Quarantine deletions · Platform settings · Platform audit |

File labels everywhere: "Not scanned yet", "Scan pending", "Blocked", "System generated".

---

## 11. Trade-offs

| # | Choice | Proposed | Alternative | Why | Cost |
|---|---|---|---|---|---|
| 1 | Processes | API, worker, PDF worker from one codebase | Jobs in the API | Requests never slowed; Chrome isolated | Three containers |
| 2 | Side effects | Transactional outbox → BullMQ | Enqueue from services | Nothing sent for rolled-back changes | Extra table, poller and `mc_dispatch` role |
| 3 | Distributor/customer limits | Shared `AccessScope` in the API | RLS for every scope | Simple policies; one place to test | A missed filter is caught by tests, not the database |
| 4 | Platform admin | `mc_platform` with narrow policies | `BYPASSRLS` role | Admin code cannot read business data | Extra role and policies |
| 5 | Work orders | One table with type | Table per type | One job list, parts and visit model | Nullable columns, CHECKs |
| 6 | Attachments | Nullable FK per owner + CHECK | Polymorphic owner | Real tenant-safe foreign keys | Migration per new owner type |
| 7 | Settings | Validated `jsonb` with code defaults | Column per setting | New settings need no migration | Validation in code |
| 8 | Warranty terms | `jsonb` snapshot | Copied child rows | Simple evaluation | Harder cross-machine queries |
| 9 | Timeline | Written with the source record | SQL view over sources | Fast reads; ready for IoT entries | Each module writes its entry (tested) |
| 10 | Out of scope | 404 | 403 | Existence never leaks | Harder debugging; request IDs logged |
| 11 | Auth | Vetted pieces (Argon2, TOTP, Node crypto) + own session table | Auth framework | Fits users / identities / RLS exactly | We write and test the flows |
| 12 | Validation | Shared Zod schemas | class-validator DTOs | One schema for API, OpenAPI and forms | `nestjs-zod` integration |
| 13 | PDF | Headless Chrome in a PDF worker | pdfmake / pdfkit | Editable branded templates | ~300 MB image, third container |
| 14 | Storage | Standard S3 calls; SeaweedFS (pinned) locally and on the server (D-074) | MinIO; Amazon S3; provider features | No lock-in; no cloud dependency | Signed links must be tested through the proxy from outside the office; we run backups and upgrades ourselves |
| 15 | Customer files | Photos only, scanned, re-encoded; M5 steps enforced in order | Any type; manual rollout | Customer files never served raw or unscanned | HEIC decoder; ClamAV container; short wait before a photo shows |
| 16 | UI | Mantine behind shared components | Mantine in screens | Consistent behaviour; kit replaceable | Thin wrapper layer |
| 17 | Dates and SLA | Luxon + own business-hours functions | date-fns-tz | Clear time zones; testable with `now` | One dependency |
| 18 | Session settings | Platform-level settings | Per-tenant settings | Sessions span tenants; strictest rule stays simple | One policy for all tenants |
| 19 | Rate limiting | Redis with in-memory fallback | Redis only | Limits never switch off | In-memory limits are per process during a Redis outage |

---

## 12. Dependencies

All at the current stable or LTS release, pinned exactly at step 4. Approved with this design: `rate-limiter-flexible`.

| Where | Packages |
|---|---|
| API | `@nestjs/*`, `prisma`, `@prisma/client`, `zod`, `nestjs-zod`, `@nestjs/swagger`, `bullmq`, `ioredis`, `@node-rs/argon2`, `otplib`, `rate-limiter-flexible`, `luxon`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `nodemailer` (SMTP, every environment), `qrcode`, `csv-parse`, `file-type`, `nestjs-pino` |
| PDF worker | `playwright-core` with bundled Chromium |
| Worker, M5 | `sharp`, `heic-convert`, a ClamAV client |
| Web | `react`, `react-dom`, `vite`, `react-router`, `@tanstack/react-query`, `react-hook-form`, `@hookform/resolvers`, `@mantine/core`, `@mantine/hooks`, `@mantine/dates`, `@mantine/notifications`, `@fontsource-variable/inter` (D-087) |
| Tests and tools | `vitest` with the official NestJS Vitest setup (`unplugin-swc`), `supertest`, `@playwright/test`, `@axe-core/playwright` (D-087), `eslint`, `typescript-eslint`, `prettier` |
| Local Docker | PostgreSQL, Redis, SeaweedFS (pinned; licence confirmed from its LICENSE file), Mailpit; ClamAV from M5 |

---

## 13. Build order and milestone gates

Done-when conditions are the ones in `docs/status.md` and BRD 24.4 (D-042). This table adds which tables each milestone creates and the design's own tests.

| Milestone | Tables created (own migration) | Extra tests |
|---|---|---|
| M1 | Helper functions; roles; 3.2 identity and platform tables; `tenants`, `tenant_settings`, `tenant_modules`, `tenant_file_controls`, `org_units`, `teams`, `team_members`, `distributors`, `memberships`, `membership_roles`, `invitations`, `numbering_sequences`, `audit_log`, `outbox_events`, `idempotency_keys`, `manufacturers`; `resolve_invitation`, `accept_invitation`, `platform_read_tenant_audit`. In M1-5: `auth_email_outbox.token_expires_at` and `failed_at` (migration `20261217120000_m1_5_auth_email_outbox`). In M1-8: `password_resets.cancelled_at`, one open reset per user and one open invitation per membership, `invitation_details`, `memberships.contact_phone`, clean contact emails and one membership per email per tenant (migration `20261217130000_m1_8_invitations_resets`, D-072). In M1-9 (at the start of M6, D-071): `platform_admins` columns, `password_resets.purpose`, new `auth_email_outbox` kinds, the `mc_admin_cli` role, `activate_platform_admin`, `tes_admin_email_in_use`, the TES-admin refusal in `accept_invitation`. In M1-10: `platform_invite_first_admin`, replacing `mc_platform`'s direct inserts (D-058 to D-060) | First task: schema review items 1 to 4 against real PostgreSQL (NULLIF on a reused pooled connection; payer-style nullable CHECK; lookup function ownership, grants and one-row results; dispatch row policies). Then two-tenant isolation with parallel requests through the pool; memberships sign-in rule cannot leak inside a tenant or change roles; session limits, strictest-limit rule, MFA re-prompt and recovery, re-authentication, email change, password reset, session revocation, rate limits with Redis down; invitation and reset emails |
| M2 | Customers, sites, contacts, relationships, `import_batches`, `import_row_errors`, catalogue (models, components, reading parameters), machines and their child tables, `qr_lookup` + QR functions, `files`, `attachments` (machine and model owners only), readings (without `work_order_id`), machine components (without `source_parts_used_id`), timeline, `external_id_map`; FKs from `memberships` and `membership_sites` to customers and sites. Migration `20261218100000_m2_machine_passport` (owner-reviewed SQL, D-077), with `memberships` kind `customer`, `membership_sites`, `tenants.logo_file_id` and the default manufacturer and operating-hours parameter for existing tenants | Signed upload and download on the on-premises staging server over HTTPS, from a phone on mobile internet (D-074); owner, operator, previous owner, and transfer service-summary tests |
| M3 | `skills`, `membership_skills`, base `work_orders` (no ticket FK), `work_order_visits`, checklists, `acknowledgements`, `generated_documents`, installation, warranty and AMC tables (claims without `ticket_id`, AMC contracts without `sla_policy_id`), `coverage_decisions` (without `ticket_id`), `failure_categories`; adds `attachments.work_order_id`, `contract_id`, `dispatch_record_id` and `machine_readings.work_order_id` with their FKs and CHECKs | AC-017 on an approved and a pending distributor-created machine; AMC transfer review returns "pending review"; PDF worker tests |
| M4 | Tickets and their child tables, SLA tables, estimates, decisions, overrides, charges, `parts`, `parts_used`, notifications; ticket FK and CHECK on `work_orders`; adds `ticket_id` to `warranty_claims`, `coverage_decisions` and `attachments`, `amc_contracts.sla_policy_id` and `machine_components.source_parts_used_id`, each with its FK and CHECK; installation, warranty-expiry and AMC-renewal reminders start here | One approved and one shared estimate per work order enforced by the database |
| M5 | Maintenance tables; maintenance FK and CHECK on `work_orders`; scan and conversion columns in use | Each M5 file step; customer request with photo; EICAR blocked |
| M6 | M1-7 (MFA: TOTP secrets and recovery codes in use) and M1-9 (`platform_admins` columns, `password_resets.purpose`, `mc_admin_cli`, `activate_platform_admin`, `tes_admin_email_in_use`, the TES-admin refusal in `accept_invitation`), moved from M1 by D-071; then M1-8b (email change, emergency key-rotation command, deletion of finished `auth_email_outbox` rows after 30 days, with `email_change_requests.cancelled_at` and the `mc_auth` delete policy: D-072); their SQL is shown for approval first | MFA enforced for TES and tenant admins and the TES admin command working before any production use or real customer data; security test as in D-029 |

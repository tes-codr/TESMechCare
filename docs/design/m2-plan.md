# M2 Machine passport — plan

Status: **approved 18-Dec-2026 (D-077).** The SQL in [`m2-machine-passport.sql`](m2-machine-passport.sql)
was reviewed and tested on PostgreSQL 16 by the owner, with four corrections (D-077), and is run
unchanged in task M2-2.

M2 done-when (status, BRD 24.4, D-074): AC-001 passes in full; AC-016 passes for customers and
machines; uploads and downloads tested on the on-premises staging server over HTTPS, from a phone
on mobile internet; the pilot machine list, with customer names, contacts and serial numbers
replaced, imported and searchable by QR (the real list is imported in M6, after MFA).

Rules carried from M1: one branch per task, merged by pull request with green CI; only one open
branch may contain a migration (D-072); every protected endpoint declares its module (rule 6 of
M1-10): customers `CUSTOMER`, machines, catalogue, QR, readings, timeline and machine files
`REGISTRY`, imports the module of what they import; requirement IDs in test names.

---

## 1. Tasks, in build order

Each task is about the size of an M1 task. "Journey" is the Playwright journey the task adds;
every journey takes desktop and phone screenshots of its new screens.

| # | Requirement IDs | Task | Done when | Screens | Journey |
|---|---|---|---|---|---|
| **M2-1** | BRD 14 (maintainability), trade-off 12, architecture 5 | **Shared schemas.** `packages/shared` gets a build (`tsc` to `dist`, ES modules with `.js` imports, `exports` map) and holds the Zod schemas the API and web app both use: settings (moved from `apps/api/src/common/settings/schemas.ts`), tenant profile, first admin, people, organisation, audit query. API and web import `@machinecare/shared`; the web forms validate with the same schemas before sending. Closes the known issue about `packages/shared` | `pnpm build` builds shared first; API and web compile against it; a lint rule refuses a second copy of a moved schema (no `z.object` for these in `apps/*`); web form tests use the shared schemas; all M1 tests and journeys pass unchanged | None new | All M1 journeys pass |
| **M2-2** | AC-001 (schema part), D-057, D-060, D-062, architecture 3.4–3.6 | **M2 migration.** Run the approved SQL as one migration after `20261217140000_m1_10_first_admin`; `schema.prisma` pulled and kept a list where needed; function allow-list, snapshot and replay tests updated | Migration applied to development and test databases unchanged; every new table has RLS forced and the standard policy (test lists them); `mc_app` has no grant on `qr_lookup`; the four lookup functions are on the SECURITY DEFINER allow-list with owner `mc_lookup`; CHECK tests for serial normalisation, payer, kind/link, one attachment owner, import batches; existing tenants got their default manufacturer and operating-hours parameter; `migrate diff` empty | None | None (database tests only) |
| **M2-3** | FR-MCH-002, FR-MCH-004 (V1 part), OD-15, D-057 | **Catalogue.** Manufacturers (default own brand from the tenant name; new tenants get it, and the operating-hours parameter, inside the create-tenant transaction), product models (family, model, variant), flat component list, reading parameters | A new tenant has its own-brand manufacturer and operating hours; model name unique per manufacturer; a model belongs to one manufacturer (FK test); distributor users read only; deactivating a model keeps its machines; audited | Catalogue: Manufacturers · Models (with components) · Reading parameters | Tenant admin adds a model with two components |
| **M2-4** | FR-CUS-001, FR-CUS-002, FR-CUS-003, FR-CUS-005 (V1 part), AC-001, AC-016 (customers) | **Customers.** Customers, sites, contacts, relationships, external IDs; `AccessScope` for customers: distributor users see customers of their linked machines and those they created (4.2) | AC-001 for customers (same GSTIN and names in two tenants, no cross-tenant read); AC-016 for customers through the API (distributor 1 cannot list, read or change distributor 2's customers: 404); site belongs to its customer (FK); contact consent recorded; audited | Customers (search, filters, paging) · Add customer · Customer (sites, contacts, relationships, external IDs) | Staff add a customer with two sites and a contact; a distributor admin adds one of their own |
| **M2-5** | FR-MCH-004 (documents), architecture 7.1–7.2, D-030, D-052, D-074 | **Files.** Storage service (standard S3 calls only), signed upload and download, upload rules by content type and size, `files` and machine/model `attachments`, "Not scanned yet" label, the dependency approvals for `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`, `file-type` | Upload refused on wrong content, extension mismatch or size; the signed link works once within its time and for that size and type only; a stored file has hash and detected type; customers cannot open files before M5 (test with a customer membership); scope checked before every link; audited; tested against local SeaweedFS through a local proxy with a different host name | Attachment panel (shared component) on Model and, in M2-6, Machine | Upload a PDF manual to a model and download it |
| **M2-6** | FR-MCH-001, FR-MCH-002, FR-MCH-004, FR-INS-006 (approval part), AC-001, AC-016 (machines) | **Machines: register and passport.** Register a machine (permanent UUID; manufacturer + model; serial or reason; owner, site; dates; configuration; components); distributor-created machines start `pending` and need approval or rejection with a reason, by the tenant admin or a service manager (D-077); machine documents; `AccessScope` for machines (active distributor link) | AC-001 in full (same serial in two tenants accepted; same serial and manufacturer refused in one tenant, also with different spacing or case); AC-016 for machines through the API; a pending machine is not used by later modules (flag tested); Machine ID never derived from serial or external ID (test: same serial re-registered after retirement gets a new ID); audited | Machines (search by serial, customer, model, status; paging) · Register machine · Machine passport (overview, configuration, components, documents) · Approvals | Staff register a machine; a distributor admin registers one, staff approve it |
| **M2-7** | FR-MCH-003, FR-MCH-007, D-020, D-026, D-051 | **Ownership, operator, distributor, replace and retire.** Owner and operator transfers now or at a future date (daily job applies them), paying customer, distributor link changes, replacement and retirement; timeline entries for each; service summary rules | Owner, operator, previous owner and transfer service-summary tests (architecture 13, M2 row); the site may belong to the owner or the operator, and removing or changing the operator moves the site and the paying customer in the same transaction (D-077); history rows are never rewritten (grant tests); paying customer resets to the owner when it stops being owner or operator, audited; a distributor change ends the old link at once; replacement keeps the predecessor's history and links both; the transfer job is safe to run twice | Machine: Ownership panel, Distributor panel, Replace, Retire | Staff transfer a machine to a new owner at a future date, then the job applies it |
| **M2-8** | FR-MCH-006 (V1 part), FR-MNT-001 (hours source), FR-SRV-008 (history part) | **Readings and timeline.** Manual operating-hours readings (staff, engineers; customers in M5); a reading lower than the last accepted one goes to `pending_review`; review screen; the machine timeline (who, what, when; customer-visible and service-summary flags) | Lower hours go to pending review and are not used until accepted; readings in the future (beyond 5 minutes) refused; timeline shows registration, approval, transfer, document and reading entries in order, with names; previous owner sees nothing after transfer; audited | Machine: Readings · Timeline; Readings to review | Engineer records hours, a lower value waits for review, a manager accepts it |
| **M2-9** | FR-MCH-005, D-040 | **QR.** Token issue and replacement, label printing, signed-in scan (`/machines/by-qr`), the public card (`/q/{token}`), dependency approval for `qrcode` | Token stored only as a hash; tokens written only through `qr_register` and `qr_remove`, so `machine_qr_tokens` and `qr_lookup` always agree, also for replacements at the same moment; a replaced token stops working at once (public and signed in); another tenant's token gives 404 when signed in; the public card shows only tenant name, logo, service phone and model; unknown tokens are limited per IP address like failed link tokens; labels print on A4 sheets of 3 × 8 (see 5) | Machine: QR panel (issue, replace, print) · Print labels (one or many) · Public card | Staff issue a label, scan the URL on a phone (signed out: card; signed in: machine) |
| **M2-10** | FR-CUS-004 (V1 part), FR-CUS-005 (V1 part), FR-ANA-002 (export part) | **Import and export.** CSV import of customers (with sites and contacts) and machines: upload, dry run with per-row errors, commit once; re-runs update or skip instead of duplicating; CSV export of customers and machines within the user's scope; dependency approval for `csv-parse` | Dry run writes nothing but the batch and its errors; a batch with any error cannot be committed (database CHECK and API); committing twice is refused; re-importing the same file reports every row unchanged and creates nothing; a distributor user can import only into their own scope; export contains only rows in scope | Import (upload, dry-run report with error list and download, commit) · Export buttons on Customers and Machines | Import the sample customer and machine files with two deliberate errors, fix them, commit, import again: all unchanged |
| **M2-11** | FR-PORT-001 (data part), BRD 5 (customer roles), D-060 rule 7, D-062 | **Customer users: data and roles.** Customer memberships (`kind = customer`, `customer_id`), roles `customer_admin` and `customer_user`, `membership_sites` (empty = all sites), `can_approve_estimates`; staff register customer people; `AccessScope` rules for customer memberships written and tested at the API level; invitations to customer people are refused until the portal (M5) | A customer membership cannot be distributor or staff (CHECK); a site from another customer is refused (FK); scope tests: a customer membership sees only machines its customer currently owns or operates, site limits applied, previous owner sees nothing (service tests with a test session); "Invite" refused with "Customer sign-in arrives with the customer portal"; audited | Customer: People tab (register, roles, site limits, "can approve estimates") | Staff register a customer admin with site limits |
| **M2-12** | M2 done-when (pilot data), P6 | **Pilot data trial.** The pilot's machine list, with customer names, contacts and serial numbers replaced, imported through M2-10 and searchable by QR; fixes found on the way | The anonymised list imports with no errors; every machine has a label and its token resolves; search by (replaced) serial and customer works; import time and screen speed with the pilot's volume (P5) recorded | None new | None new (run the M2-10 journey on the pilot file locally) |
| **M2-13** | D-074, D-071, T5 to T11 | **First on-premises staging deployment.** Staging server or VM per architecture 9: reverse proxy with HTTPS (app host and S3-only file host), containers on an internal network, roles bootstrap (9.1), secrets files, migrations, worker, SMTP, backups (pgBackRest and file backups with an alert), server basics; the staging demo-data command and first users (T5) | Uploads and downloads work over HTTPS **from a phone on mobile internet**; unsigned or listing requests to the file host are refused; PostgreSQL, Redis and SeaweedFS admin are unreachable from outside (scan from outside); `privileges.db.test.ts` expectations checked on staging (9.1); a backup runs and a failed backup alerts; demo users sign in; the M2 journeys pass against staging | None new | All journeys run against the staging URL with demo data |

Order rationale: shared schemas first, so every M2 form uses them; the one migration early, so
only one branch ever carries M2 schema; catalogue and customers before machines; files before
machine documents and imports; QR after machines; import after everything it fills; pilot data
and staging last.

---

## 2. Schema (summary of the SQL)

New tenant tables (standard policy, RLS forced): `customers`, `customer_sites`, `contacts`,
`customer_relationships`, `external_id_map`, `membership_sites`, `files`, `product_models`,
`components`, `reading_parameters`, `machines`, `machine_configuration`, `machine_components`,
`machine_distributor_links`, `machine_ownership_history`, `machine_readings`,
`machine_activity_events`, `machine_qr_tokens`, `attachments`, `import_batches`,
`import_row_errors`. Non-standard (3.11): `qr_lookup` (no `mc_app` grant; lookup functions only).

Changed M1 tables: `memberships` gains kind `customer` and `customer_id` (FK, CHECK replacing
`memberships_check`, unique `(tenant_id, id, customer_id)`); `membership_roles` allows
`customer_admin` and `customer_user` on customer memberships; `tenants.logo_file_id` (FK to the
tenant's own file; `mc_app` may update it).

Lookup functions (owned by `mc_lookup`, EXECUTE for `mc_app` only): `qr_resolve`, `qr_register`,
`qr_remove`, `public_machine_card`.

Data: every existing tenant gets its own-brand manufacturer (named after the tenant) and the
`operating_hours` reading parameter, looping over tenants as `mc_owner` with `app.tenant_id` set
(D-045). New tenants get both in the create-tenant transaction (`mc_platform` may insert only an
own-brand manufacturer and only `operating_hours`, by policy).

Small changes from architecture 3.4–3.6, for approval with the SQL:

| Where | Change | Why |
|---|---|---|
| `machines` | `site_customer_id`: the site belongs to the owner or the operator (FK and CHECK) | Q-M2-3 (D-077) |
| `machine_ownership_history` | each from/to site belongs to its from/to customer (FKs) | D-077 |
| History tables | `mc_app` inserts and updates only status columns; no DELETE | Add-only history (D-077) |
| `machine_qr_tokens` | `mc_app` reads only; `qr_register`/`qr_remove` write both QR tables under a per-machine lock | D-077 |
| `machine_readings` | `parameter_id` (FK) instead of `parameter_code` | Model-specific parameters can share a code; a foreign key keeps readings valid |
| `reading_parameters` | `increasing` flag | Which parameters must not go down (hours); others (temperature) never go to review for being lower |
| `machine_qr_tokens` | `hint` (last 4 characters), `revoked_reason` | Staff can match a printed label to the machine; revocations explained |
| `files` | `declared_mime`, `deleted_at`, CHECKs tying system origin to `not_required` scan | Declared and detected type compared on completion; quarantine deletion (D-032) |
| `attachments` | `removed_at`; `category` list | Documents are hidden, never deleted |
| `customers`, `customer_sites`, `contacts` | `status` | Never hard-deleted (3.1) |
| `machine_ownership_history` | `cancelled_at`; at most one waiting change per kind | A future transfer can be withdrawn before it applies |
| `machines` | `serial_norm` checked by CHECK, not computed by the database | Prisma cannot write a table with generated columns safely; the API normalises and the CHECK proves it |
| `import_batches` | status `committing`, `summary`, `failed_reason` | Commit once; dry-run and commit counts |
| `machines` | operating status only `unknown` until a source and time are recorded | "Silence never means stopped or fault" enforced by CHECK |

---

## 3. Customer users (data and roles in M2; portal in M5)

- **Membership:** `kind = 'customer'`, `customer_id` required, no distributor. Roles
  `customer_admin` (manages their customer's people and site limits; approves estimates by
  default, BRD 9.6) and `customer_user` (sees permitted machines, raises and tracks requests;
  approves only with `can_approve_estimates`).
- **Site limits:** `membership_sites`; empty means every site of the customer. A site-limited
  user sees only machines at those sites of their own customer, so never operated machines
  (architecture 4.2; the screen warns, 10).
- **Scope (4.2):** machines whose current owner or operator is the customer; tickets,
  attachments and timeline entries by the customer stored on the record (D-051); previous
  owners and operators see nothing. Built and tested in M2-11 at the service level; screens in M5.
- **Permissions:** two new roles in the permission map with no tenant-screen permissions; who may
  give them: tenant admin (`roles.assign_customer`), later customer admins within their own
  customer (M5). Distributor users cannot give customer roles.
- **Sign-in:** until M5, customer people can be registered but not invited; the API refuses the
  invitation with a clear message. From M5, the session step also needs `PORTAL` active
  (architecture 4.1).

---

## 4. Import (M2-10)

CSV, UTF-8, comma-separated, first row = column names, at most 20 MB (setting). Dates in the
tenant's date format (default `DD-MM-YYYY`). One file per kind.

**Customers file** (one row per site; rows with the same customer key are one customer):

| Column | Required | Notes |
|---|---|---|
| `external_system`, `external_id` | Together, optional | Stored in `external_id_map`; best key for re-runs |
| `legal_name` | Yes | |
| `display_name` | No | Defaults to `legal_name` |
| `gstin` | No | 15 characters |
| `billing_line1`, `billing_line2`, `billing_city`, `billing_state`, `billing_pin`, `billing_country` | No | |
| `site_name` | Yes | Unique per customer |
| `site_line1`, `site_city`, `site_state`, `site_pin`, `site_access_instructions` | No | |
| `contact_name`, `contact_email`, `contact_phone`, `contact_role` | No | Email or phone needed when a name is given; phone with country code |

**Machines file:**

| Column | Required | Notes |
|---|---|---|
| `external_system`, `external_id` | Together, optional | Best key for re-runs |
| `manufacturer` | No | Defaults to the own brand; must exist |
| `model`, `variant` | Model yes | Must exist in the catalogue for that manufacturer |
| `serial_number` | One of the two | Normalised: trimmed, upper case, no spaces |
| `serial_missing_reason` | One of the two | |
| `owner_customer` | Yes | Customer `external_id`, else GSTIN, else exact legal name |
| `site_name` | Yes | A site of the owner |
| `operator_customer` | No | Same matching as owner |
| `manufacture_date`, `delivery_date`, `installation_date` | No | |
| `distributor` | No | Distributor name; creates the active link |
| `operating_hours` | No | Becomes an accepted reading, source `import` |
| `commercial_refs` | No | Text |

Made-up sample rows until the pilot sample arrives (P6):

```
external_system,external_id,legal_name,gstin,site_name,site_city,site_pin,contact_name,contact_phone
tally,CUST-0001,Sahyadri Packaging Pvt Ltd,27AAACS1234F1Z5,Chakan Plant,Pune,410501,Meera Kulkarni,+919800000001
tally,CUST-0001,Sahyadri Packaging Pvt Ltd,27AAACS1234F1Z5,Ranjangaon Unit,Pune,412220,Vikram Patil,+919800000002
tally,CUST-0002,Godavari Agro Foods,,Main Factory,Nashik,422010,Anil Shinde,+919800000003
```

```
external_system,external_id,model,serial_number,owner_customer,site_name,installation_date,distributor,operating_hours
tally,MC-1001,PX-200,PX200-23-0041,CUST-0001,Chakan Plant,12-03-2024,Acme North Distributors,5120
tally,MC-1002,PX-200,px200 23 0042,CUST-0001,Ranjangaon Unit,02-08-2024,,2210
tally,MC-1003,RX-50,,CUST-0002,Main Factory,15-01-2025,,
```

(Row 3 of the machines file has no serial and no reason: the dry run reports it.)

**Dry run.** Upload the file (M2-5 flow), then `POST /imports/{kind}` with its file ID. A worker
reads it, validates every row and writes `import_row_errors` (row number as in the file, column,
code such as `required`, `unknown_model`, `duplicate_in_file`, `ambiguous_customer`,
`invalid_date`, `serial_taken_by_other_machine`, and a plain message). Nothing else is written.
The batch becomes `dry_run_ready` with counts: rows to create, update, unchanged, and errors. The
screen lists errors by row and column, can download them as CSV next to the original values, and
enables **Commit** only when there are none; the database refuses to commit a batch with errors.

**Commit** (`POST /imports/{id}/commit`): status moves `dry_run_ready → committing` once (a second
request gets 409), the file is validated again in the same transaction, rows are written, audit
and timeline entries are added (`source_type = import`), and the batch becomes `committed` with
its counts. If anything fails, the transaction rolls back and the batch is `failed` with a reason.

**Re-runs never duplicate.** Customers are matched by `(external_system, external_id)`, else
GSTIN plus name (D-077: GSTIN is not unique); more than one match is an error for review, never a
guess. The tenant admin types the external system name (D-077). Sites
match by name within the customer, contacts by email or phone. Machines match by
`(external_system, external_id)`, else `(manufacturer, serial_norm)`, which the database keeps
unique. A matched row updates only fields that differ (else "unchanged"). A machine with neither
serial nor external ID cannot be matched again, so the dry run warns that a re-run would create it
a second time and asks for an external ID.

---

## 5. QR (M2-9)

- **Token:** 16 random bytes from the operating system's random source, base64url without
  padding: **22 characters**, e.g. `https://<app host>/q/Qm9Tc2x2X0J4cE5aV0d6`. Only the SHA-256 is
  stored (`machine_qr_tokens`, `qr_lookup`). 128 bits cannot be guessed; the token is a printed
  identifier, not a secret that grants access: it opens only the public card, and a signed-in
  user's own access rules.
- **Label:** a print page in the web app with labels drawn as SVG by `qrcode` (error correction
  level M; the URL fits QR version 4, 33×33 modules). Default label 50 × 25 mm: QR code 20 mm on
  the left; on the right the tenant name, model, "Scan for service", the service phone and the
  token hint (last 4 characters). Print one label from the machine page, or many from the
  machine list (A4 sheet of 3 × 8 labels, 70 × 37 mm). Until the pilot answers, A4 sheets of 3 × 8
  labels (D-077). A PDF label (`/qr/label.pdf`) arrives with the PDF worker in M3.
- **Replace:** `qr_register(machine, token_hash, hint, reason)` revokes the old token in
  `machine_qr_tokens`, removes its `qr_lookup` row and inserts both new rows, one call at a time per
  machine; `qr_remove(machine, reason)` withdraws a label. `mc_app` cannot write either table
  itself (D-077). Audited.
- **Public card** (`/q/{token}`, API `GET /public/qr/{token}`): the tenant's logo and name, the
  model name, the service phone as a call button, and "Sign in to see this machine". Nothing about
  the customer, site, serial, Machine ID or history. Only for an active tenant and an approved
  machine; otherwise "This label is not in use". Unknown tokens count against the per-IP limit
  for failed tokens. `Cache-Control: no-store`, no search-engine indexing.
- **Signed in:** the page sends staff and engineers of that tenant to the machine
  (`GET /machines/by-qr/{token}`, scope checked); another tenant's token gives "not found".
  Customers follow in M5.

---

## 6. Files (M2-5, M2-13)

```
Phone/browser ──HTTPS──> app host (proxy) ──> API          (permission, scope, limits)
Phone/browser ──HTTPS──> files host (proxy) ──> SeaweedFS S3 (signed requests only)
API ──internal network──> SeaweedFS S3 and filer (admin ports never exposed)
```

1. **Ask to upload:** `POST /files` with name, declared type, size and purpose. The API checks
   the permission, the allowed types and size limits (settings) and creates a `pending` row with a
   random key `<tenant>/<32 hex>`. It returns a signed `PUT` URL for the **files host**, valid
   5 minutes, signed for that key, `Content-Type` and `Content-Length`, so another size or type
   is refused by SeaweedFS.
2. **Upload:** the browser `PUT`s the bytes straight to the files host. The proxy passes only
   requests that carry an S3 signature to the SeaweedFS S3 port; SeaweedFS has no anonymous
   identity and the app's key may not list buckets. CORS on the files host allows only the app's
   origin, methods `PUT` and `GET`.
3. **Complete:** `POST /files/{id}/complete`. The API reads the object over the internal network,
   checks the content (magic bytes with `file-type`) against the declared type and extension and
   the size, computes SHA-256, and marks it `stored` (scan status `not_scanned` until M5). A
   mismatch removes the object and refuses with a plain message.
4. **Attach:** `POST /machines/{id}/attachments` or `/models/{id}/attachments` with the file ID,
   category and title. Audited and written to the timeline.
5. **Download:** `GET /files/{id}` checks scope (and, from M5, scan rules), then returns a signed
   `GET` URL for the files host valid 5 minutes, with `Content-Disposition: attachment` for PDFs
   and documents and `inline` for photos.

Signed URLs are made with the **public files host** as endpoint, because the signature covers
the host; the API uses a second S3 client with the internal endpoint for its own reads. From a
phone outside the office this works because the files host is public over HTTPS; nothing else of
SeaweedFS is. Locally the same flow runs against SeaweedFS on 127.0.0.1:8333 behind a small test
proxy with its own host name, so the "public host differs from internal host" case is tested
before staging. Uploads never completed are removed by a daily job after 24 hours (object
removed; the `pending` row stays as a record).

---

## 7. Open questions that block a task

| # | Question | Blocks |
|---|---|---|
| P5 | Number of machines, customers, sites, engineers and distributors? | M2-10 (import size per commit), M2-12 |
| P6 | Machine, warranty and AMC spreadsheets with 20–50 sample rows (personal details replaced)? | M2-10 (final column list), M2-12 |
| P8 | Required numbering format? Does the pilot want a visible machine number besides the serial? | M2-6 (only if a machine number is wanted) |
| P10 | Machines where owner and operator are different companies? | M2-7 |
| Q-M2-1 | Answered (D-077): A4 sheets of 3 × 8 until the pilot answers. Still open for the pilot: printer, outdoor or oil-resistant stock | — |
| Q-M2-2 | Answered (D-077): public card as planned | — |
| Q-M2-3 | Answered (D-077): the site may belong to the owner or the operator | — |
| Q-M2-4 | Answered (D-077): GSTIN not unique; format checked; warning on screen; import matches external ID, then GSTIN plus name | — |
| Q-M2-5 | Answered (D-077): the tenant admin types the external system name | — |
| Q-M2-6 | Answered (D-077): tenant admin and service manager | — |
| Q-M2-7 | Answered (D-077): printable label page in M2, PDF label in M3 | — |
| Q-M2-8 | Answered (D-077): all five approved | — |
| T5 | How does staging get its first users (staging-only demo command preferred)? | M2-13 |
| T6–T9, T11 | Server owner; operating system and hardware; public address, domain and files host name; SMTP server and sending domain; who maintains the server | M2-13 |
| T10 | Second backup location | M2-13 (backup copy), M6 restore test |

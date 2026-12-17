# Status

## In progress
M1-1 to M1-4 done. The M1 migration `20261216120000_m1_platform` is frozen (D-062): every schema change is a new migration. CI runs on every push (https://github.com/tes-codr/TESMechCare, D-067). Inserts into `memberships` and `audit_log` go only through the db layer's insert functions (D-066).
M1-5 (Foundations) in progress. Part 1 done 17-Dec-2026, each item committed with `pnpm check` and `pnpm test:db` passing:
- (a) `audit.record` and its test helper;
- (b) the permission map (D-068: grants to confirm);
- (c) the error format, typed settings and `Idempotency-Key`;
- (e) the seed (`pnpm --filter @machinecare/api seed`);
- (f) the shared components and page layout;
- `pnpm setup:local add-missing`.

(d), the auth email queue: approved with corrections (D-069), migration `20261217120000_m1_5_auth_email_outbox` applied locally, and built:
- worker, sweep and expiry;
- per-role row-level security;
- keyring `AUTH_EMAIL_KEYS`;
- end-to-end test through BullMQ, Redis and Mailpit.

M1-5 is done when this is pushed and CI passes. Not started: M1-6. Migration SQL is shown and approved before it is run, including locally (D-056).

## Milestones
| Milestone | Scope | Done when |
|---|---|---|
| M0 Design | Schema, API, key screens, pilot data sample | OD-13 to OD-19 closed and Version 1 scope approved |
| M1 Platform | Sign-in, sessions, MFA and recovery, tenants, roles, memberships, distributors, module on/off, audit, idempotency keys | Tenant isolation and distributor scope proven on M1 tables, including parallel requests through the connection pool; entitlement error proven on a test endpoint; all agreed session, MFA, re-authentication and rate-limit tests pass; invitation and reset emails work |
| M2 Machine passport | Customers, sites, machines, documents, QR, import batches, timeline, manual readings | AC-001 passes in full; AC-016 passes for customers and machines; uploads and downloads tested against real S3; pilot machine list imported and searchable by QR |
| M3 Installation and coverage | Installation, commissioning, warranty, AMC, coverage check, skills; base work orders, visits, checklists, acknowledgements and PDF generation | AC-017 passes; AC-011 passes on real modules; coverage check and AMC visit ledger pass their own tests |
| M4 Service | Tickets, SLA, estimates, parts used, service report, notifications; ticket foreign keys on work orders | AC-004, AC-008, AC-009, AC-019, AC-021, AC-022 and AC-023 pass; AC-016 passes for service work |
| M5 Maintenance and portal | Maintenance plans, customer portal, dashboards, malware scanning (in the order below), customer photos | AC-002, AC-005, AC-018 pass; customer can raise and track a request; a customer can raise a request with a photo; a test malware file is blocked; each step of the M5 file order has a passing test |
| M6 Pilot release | Security test, backup restore, usability tests, training | Security, backup restore and usability tests pass; the V1 parts of BRD 22.7, 22.9 and 23.9 pass; at least two active TES admins exist; pilot customer signs off |

### M5 file order (D-031)
1. Turn on the scanner for new uploads.
2. Scan all existing files.
3. Turn on the "only clean files" rule for everyone.
4. Only then open customer access to files and customer photo uploads.

### M6 security test (D-029)
The M6 security test covers tenant isolation, distributor and customer access, sign-in, sessions and MFA, module entitlement, file upload, scanning and download, PDF generation, QR links, audit records, secrets and third-party packages. It is done when no critical or high issue is open, and every medium issue has an owner and a due date. Someone who did not write the code being tested carries it out.

## Tasks

M1 tasks, in build order. M1-1 to M1-4 are done (see Done). The M1 SQL review is done (D-064). Every task that changes the schema shows its migration SQL and waits for approval before anything is run (D-056).

| # | Requirement IDs | Task | Done when |
|---|---|---|---|
| M1-2 | BRD 14 (versioned migrations), D-045, D-054, D-055, D-063 | **Done 16-Dec-2026.** **Prisma Migrate, privileges and test safety.** Add Prisma 7.10.1 (`prisma`, `@prisma/client`, `@prisma/adapter-pg`) with the `app` schema and models for the M1 tables only. Build the `db` layer: one client per role, `withTenant(tenantId, fn)` and `withSignIn(userId, fn)` (transaction-local settings, never held across network calls), and a lint rule that blocks the base clients outside `db` (OD-18). The M1 schema is one Prisma migration (D-063). Recreate the empty local database and apply everything from the start with `prisma migrate deploy` (nothing marked as already applied). New migrations: `migrate dev --create-only`, SQL reviewed, then `migrate deploy`. `db push` and `migrate reset` only on the local database. Default `REVOKE EXECUTE … FROM PUBLIC` without `IN SCHEMA` for every role that creates functions. Database tests run only against a database whose name starts with `machinecare_test` on an allowed host and port, and stop before connecting anywhere else. The shadow database exists only locally and in CI; no production role gets `CREATEDB` | Clean install from an empty database succeeds with `migrate deploy` and output is shown; `prisma migrate diff` between the migrations and `schema.prisma` is empty, or contains only listed and explained items that Prisma cannot represent (no database rule is ever removed to make it empty); a snapshot test of all policies, grants, triggers and functions is identical before and after `migrate deploy` and a no-op `migrate dev --create-only`; a test creates a new function as `mc_owner` and proves `mc_app` cannot run it; a test lists every `SECURITY DEFINER` function with owner, `search_path` and grantees and fails on anything not in the allow-list; the test guard refuses a non-test database name and a wrong port (tested); `withTenant()` and `withSignIn()` tested, and the lint rule fails on a base-client import outside `db` (tested); CLAUDE.md migrate commands updated |
| M1-3 | BRD 14 (automated tests), AC-001 (part), D-055, D-067 | **Done 17-Dec-2026: first GitHub run passed (run 49997176316).** **CI.** Pipeline runs `pnpm check` and `pnpm test:db` with PostgreSQL 18 and Redis services, the roles bootstrap and `migrate deploy`. Database tests fail when the database is unreachable; they are never skipped. Review the roles bootstrap for RDS and list every step that needs superuser | CI passes on a clean run; a run with the database service removed fails in `pnpm test:db`; RDS bootstrap list written to `docs/architecture.md` 9 with a replacement for each superuser step |
| M1-4 | AC-001 (part), BRD 15, BRD 20 (tenant data leakage), D-043 | **Done 17-Dec-2026: 10 of 10 runs locally and 10 of 10 in CI; a control proves that with the tenant set for the session instead of the transaction (test-only helper) the same checks fail.** **Parallel-request isolation.** Small pool (for example 3 connections) and many concurrent mixed-tenant requests (hundreds, interleaving tenant A, tenant B, sign-in and no-tenant work) through `withTenant()` and `withSignIn()` | Every request sees only its own tenant's rows, sign-in sees only the user's memberships, no-tenant work sees nothing; connections are proven reused (backend PIDs); passes repeatedly in CI |
| M1-5 | FR-PLT-005, BRD 7.3, BRD 15, BRD 22.8 (UX-06), D-001, D-003, D-049, D-060 | **Foundations.** (a) `audit.record(tx, …)` in the caller's transaction, built on `insertAuditEntry()` (D-066), and a test helper that asserts an action wrote its audit entry. (b) Role-to-permission map in code and the permission check. (c) Error format (`code`, `message`, `details`, `requestId`), typed tenant and platform settings with defaults, `Idempotency-Key` handling. (d) Auth email queue: `auth_email_outbox`, encrypted tokens, global `auth-email` queue, retries counted in `attempts` with each failure logged without the token (no attempts table), `payload_enc` removed after sending, when the token expires and when sending finally fails (`token_expires_at`, `failed_at`; SQL shown first), sending through Mailpit locally. (e) Local seed data: two tenants, two distributors, staff and distributor users, and a local TES admin (until M1-9). The seed refuses to run outside local and test databases. (f) First shared Mantine components and the page layout | Each part has a passing test: (a) helper fails when an entry is missing; (b) unknown permission is denied; (c) error shape and idempotent replay; (d) email reaches Mailpit, payload removed after sending, after token expiry and after final failure (tests), a failed send increases `attempts` and the log contains no token; (e) seed runs twice without duplicates and refuses a non-local, non-test database (test); (f) component tests and the layout renders |
| M1-6 | BRD 7.3 (steps 1–2), BRD 15, D-036, D-037, D-038, D-048 | **Sign-in and sessions.** `mc_auth` client and `auth` module: password sign-in (Argon2id), session cookie, request pipeline steps 1 and 2 (session, then tenant from the session only), idle and absolute limits by role with the strictest-limit rule, tenant choice and switch, session list and sign-out, re-authentication, revoke all sessions on password change or deactivation, rate limits with Redis and in-memory fallback, breached-password check by partial hash. Screens: Sign in, Choose tenant, My account (password, active sessions) | API tests for each rule pass, including Redis down and breach-check service down; same response for unknown email; tenant ID never taken from request input (test); its audit entries tested; Playwright journey: sign in, choose a tenant, sign out another session |
| M1-7 | BRD 15, D-001, D-050 | **MFA and recovery.** TOTP set-up and verify (secret encrypted), required for TES and tenant admins, re-prompt on new device and every 30 days, ten hashed recovery codes, TES-admin reset of a tenant admin with identity check and reason, second TES admin required for a TES admin's reset; every reset ends all sessions and emails the user through the Foundations email queue. Screens: MFA set-up and verify, recovery codes, MFA reset (TES admin) | Tests pass for each rule, including a TES admin unable to approve their own reset; its audit entries tested; Playwright journey: a new tenant admin is forced through MFA set-up at first sign-in |
| M1-8 | BRD 15, FR-NOT-003 (auth emails), D-004, D-012, D-038, D-049 | **Invitations, resets and email change.** Invitation create and accept (`resolve_invitation`, `accept_invitation`); password reset request and use; email change with confirmation of the new address and notice to the old one; all through the Foundations email queue. A completed reset ends all the user's sessions and never skips MFA. Screens: Accept invitation, Forgot and reset password, Confirm email change, email section of My account | Emails arrive in Mailpit and each link works once; reset link expires after 30 minutes (setting); same response whether or not the email exists; existing-user invitation response identical to new-user one; no readable token in the database after sending (test); a reset ends all sessions and the next sign-in still asks for MFA (test); new email active only after confirmation (test); its audit entries tested; Playwright journey: accept an invitation, set a password and sign in |
| M1-9 | BRD 15, D-050, D-058, D-059, D-060 | **TES admin command** (architecture 8.3). Adds the first and later TES admins (email, name, reason, approver, run-by; approver active and not the person added); refuses an email in use by a tenant account (`tes_admin_email_in_use`); creates a **pending** row and sends a one-time 30-minute set-up link, re-running cancels the old link; activation only through `activate_platform_admin` after password and verified MFA; cancels a pending admin; removes a TES admin and ends their sessions, never the last active one; resets a sole TES admin's MFA with a reason; `accept_invitation` refuses pending or active TES admins; runs as its own role `mc_admin_cli`; never prints or logs link, token or password; waits up to 60 seconds and reports the email result; every use audited and other TES admins emailed. Replaces the M1-5 seeded TES admin. `platform_read_tenant_audit` must then also require `platform_admins.status = 'active'` (D-064). Schema and role SQL (`platform_admins` columns, `password_resets.purpose`, `mc_admin_cli` and every grant, new email kinds, the two new functions, the `accept_invitation` change, extra `mc_lookup` grants) shown for approval first. Screens: TES admin set-up (set password, set up MFA), TES admin area landing | Tests: first admin, later admin, self-approval refused, inactive approver refused, expired and reused link refused, link of one purpose refused in the other flow, last admin cannot be removed, activation refused without password or verified MFA, email with a tenant membership or pending invitation refused, a TES admin cannot accept a tenant invitation (normal response when invited), pending-admin password reset sends nothing, app roles cannot add, deactivate or edit `platform_admins`, no link, token or password in output or logs; its audit entries tested; Playwright journey: open the link, set a password, set up MFA, reach the TES admin area |
| M1-10 | FR-PLT-001, FR-PLT-003, FR-PLT-004, AC-011 (test endpoint), BRD 7.3 (steps 3–4), D-005, D-047, D-060 | **Tenants and modules.** `mc_platform` client and `platform` service: create tenant with settings, file controls and first-admin invitation (through `platform_invite_first_admin`, which refuses when the tenant has an active tenant admin and is audited; replaces `mc_platform`'s direct inserts, SQL shown first); suspend and activate; tenant profile edit by tenant admin (profile columns only; logo upload moves to M2 with file storage); module on/off with dependency checks; request pipeline steps 3 and 4 with `MODULE_NOT_ENTITLED`. The default manufacturer moves to M2, which creates it for new tenants and adds it to existing ones. Screens: Tenants, Create tenant, Tenant modules, Platform settings (TES admin); Company profile, Modules read-only (tenant admin) | A test endpoint behind a module returns `MODULE_NOT_ENTITLED` when the module is off; REGISTRY cannot be turned off while SERVICE is on; tenant admin cannot change status or modules (test); a suspended tenant blocks sign-in to it; a first-admin invitation is refused when the tenant has an active tenant admin, and `mc_platform` cannot insert memberships, roles or invitations directly (tests); its audit entries tested; Playwright journey: TES admin creates a tenant and the first admin receives the invitation |
| M1-11 | FR-PLT-002, BRD 5, D-002, D-003, AC-016 (part) | **Memberships and distributors.** Org units, teams, distributors; staff and distributor memberships only (customer memberships come in M2 with customers); fixed roles; invitations from tenant and distributor admins; `AccessScope` for memberships. Rules: the last active tenant admin cannot be removed, suspended or demoted; nobody can give a role they are not allowed to give; a distributor admin can give only distributor roles, within their own distributor. Screens: Users and invitations, Teams, Distributors, Org units | Tenant isolation and distributor scope proven on M1 tables: tenant B and distributor 2 cannot list, read or change tenant A or distributor 1 memberships through the API; a test for each rule above; permission checks never use role names (lint or test); its audit entries tested; Playwright journey: tenant admin invites a distributor admin, who invites a distributor engineer |
| M1-12 | FR-PLT-005, BRD 15 (audit), D-040 | **Audit lists.** Tenant audit list for tenant admins; platform audit list for TES admins; reading a tenant's audit through `platform_read_tenant_audit` with a reason. Screens: Audit log (tenant), Platform audit with reason prompt (TES admin). Earlier tasks test their own audit entries | Lists show only allowed rows (tests); no role can update or delete audit rows (test); a TES admin's read of tenant audit requires a reason and is itself audited (test); Playwright journey: TES admin reads a tenant's audit with a reason |

Every task from M1-6 on includes its screens from `docs/architecture.md` section 10 and one Playwright journey for its main flow. After M1-12, the M1 done-when condition is checked as a whole (status table above).

## Done
- OD-13 to OD-18 decided; V1 scope approved (see `docs/decisions.md`). BRD updated to v1.5.
- M0 conflicts C1–C4 and gaps 1–4 resolved (D-012 to D-019).
- Design questions resolved (D-020 to D-038). Design written to `docs/architecture.md`.
- Step 3: created CLAUDE.md, README.md, .gitignore, .env.example, .claude/settings.json, .claude/rules (backend, database, frontend), .claude/skills (new-feature, review), docs/architecture.md. Design check fixes recorded as D-039.
- Schema review: changes applied (D-040 to D-052). D-039 confirmed except where replaced. M1 tables approved; M2 to M6 tables approved in principle.
- Step 4 done (D-053).
- M1-1 done (16-Dec-2026): the M1 schema applied to local PostgreSQL 18.7; schema review items 1 to 4 pass, 14 tests in `apps/api/src/common/db/schema-review.db.test.ts` (`pnpm test:db`). Found: lookup functions were executable by PUBLIC (D-054). At the time this was fixed in a second migration; that fix is now part of the single M1 migration `20261216120000_m1_platform` (D-063).
- M1-2 done (16-Dec-2026): Prisma Migrate with one M1 migration; `db` layer with `withTenant()` and `withSignIn()`; test guard (`machinecare_test` only) and lint boundary; M1 SQL revised (D-062) and its function privileges set before ownership hand-over (D-063); clean install from empty; 65 database tests pass three times in a row; `pnpm check` passes and includes the migration check.
- M1-4 done (17-Dec-2026): 400 mixed concurrent requests on 3-connection pools each see only their own data, 10 of 10 runs locally and in CI, with a leak control; inserts into `memberships` and `audit_log` only through the db layer (D-066).
- M1-3 done (17-Dec-2026): GitHub Actions CI on every push and pull request; health check waits for the bootstrap; `pnpm test:db` fails when the database is down; RDS bootstrap list in `docs/architecture.md` 9.1 (D-067). First run passed.
- M1 migration frozen (17-Dec-2026, D-062).

## Open questions

### From TES
| # | Question | Blocks |
|---|---|---|
| T1 | How many developers and testers, and how much of their time? | M0 done |
| T2 | Target date for the pilot? | M0 done |
| T3 | Approve hosting: AWS Mumbai region, managed PostgreSQL, S3 and Amazon SES? | M1 deployment |
| T4 | Decided: PostgreSQL 18 (D-055). Still to do: confirm the exact RDS version at deployment | Deployment |

### From the pilot customer
| # | Question | Blocks |
|---|---|---|
| P1 | Do engineers have mobile internet at customer sites: always, sometimes or rarely? **Risk to V1 scope:** V1 needs a connection and has no offline mode | V1 scope |
| P2 | Service hours, weekly days off and holiday list? Any 24×7 customers? | M4 |
| P3 | Response and resolution targets promised today? | M4 |
| P4 | Does waiting for parts stop the clock in your contracts? | M4 |
| P5 | Number of machines, customers, sites, engineers and distributors? | M2 |
| P6 | Current machine, warranty and AMC spreadsheets, with 20 to 50 sample rows? Replace personal details first | M2 |
| P7 | Sample commissioning certificate, service report and AMC contract? | M3 |
| P8 | Required numbering format? | M2 |
| P9 | Does every engineer and customer user have an email address? Needed before M1-6 (sign-in) and M1-8 (invitations). Until answered: an email address is required for every user | M1-6 |
| P10 | Does the pilot have machines where the owner and operator are different companies? | M2 |

### Defaults until answered
| Item | Default |
|---|---|
| Locale | INR, Asia/Kolkata, English, DD-MM-YYYY |
| Numbering | Prefix, financial year and sequence, such as `TKT/2026-27/00001`. Separate sequence per tenant and document type |
| Internet | Connection required. Unsent form text is kept on the device so a dropped signal does not lose it. This is not offline mode |

## Risks
- Engineer internet at pilot sites (P1). If coverage is poor, V1 without offline capture may not work for the pilot.

## Known issues
- The local `.env` created on 16-Dec-2026 has `REDIS_URL` pointing at port 6379, which on this machine is a native Redis service. Change that one line to `redis://127.0.0.1:63790` by hand before M1-5 (do not recreate `.env`: new passwords would not match the running databases). Claude Code cannot read or edit `.env`.
- Decide how long sent and failed `auth_email_outbox` rows are kept. They hold email addresses, and no role may delete them today, so they stay forever. Needs a retention period and a clean-up job (with a role that may delete only old finished rows) before the pilot.
- The emergency key-rotation command (architecture 8.2) is written as steps only; it is built in M1-8 with invitations and resets.
- `bullmq` 6.7.15 depends on `node-abort-controller` 3.1.1, which is marked deprecated. It is a transitive dependency; check again when `bullmq` is next updated.
- No Playwright yet: it arrives with the first journey in M1-6. Mantine is in, behind the shared components (M1-5 f).
- The settings schemas (M1-5 c) live in `apps/api/src/common/settings/schemas.ts`, not `packages/shared` as architecture 3.3 says. `packages/shared` is TypeScript source with imports that have no file extension, which the compiled API cannot load. Move the schemas when the settings screens arrive (M1-10, M1-11) and the shared package is given a build or `.js` import paths.

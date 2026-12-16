# TES MachineCare: Project Setup

**How to use**

1. Create an empty folder `machinecare/`.
2. Put this file in the root and `BRD.md` in `docs/`.
3. Open Claude Code in that folder and send:
   `Read PROJECT_SETUP.md and follow Part 2. Start with step 1.`

Items marked **(proposed)** are recommendations that the product owner has not confirmed yet.

---

## Part 1: Project brief

| Field | Value |
|---|---|
| Project name | TES MachineCare |
| What it does | Manages a machine's full service life for machinery manufacturers: installation, warranty, service, maintenance and AMC |
| Users | Manufacturer teams, their distributors, service engineers, end customers |
| Problem it solves | Machine, warranty, service and contract records are spread across systems and spreadsheets |
| Source of truth | `docs/BRD.md` (v1.4). Version 1 scope is section 24 |
| Pilot customer | Yes, for Version 1 |
| Team | Small. Exact size: TBD |
| Target date | TBD |
| Priority | Fast delivery with a stable product |

### Stack (proposed)

Use the current stable or LTS release of each item, then pin the exact version.

| Layer | Choice |
|---|---|
| Language | TypeScript, strict mode, everywhere |
| Repository | One repository with pnpm workspaces |
| Backend | NestJS, as one modular application |
| Web | React + Vite, one responsive app for staff, engineers and customers |
| Database | PostgreSQL with row-level security |
| ORM and migrations | Prisma, with SQL migrations for row-level security |
| Background jobs | Redis + BullMQ |
| Files | S3-compatible storage |
| API | REST with a generated OpenAPI document |
| Tests | Unit and API tests against a real PostgreSQL database; Playwright for key user journeys |
| Deployment | Docker |

**Not in Version 1:** TimescaleDB, MQTT broker, React Native, microservices, Kubernetes.

### Version 1 scope (proposed)

- [ ] Tenants, users, roles, distributor organisations, module on/off, audit log
- [ ] Customers, sites, machine passport, documents, QR code, CSV import
- [ ] Installation and commissioning with sign-off and certificate
- [ ] Warranty, AMC and coverage check
- [ ] Tickets, SLA clock, work orders, estimates, parts used, service report
- [ ] Preventive maintenance by calendar and operating hours
- [ ] Manual readings, inspections and machine activity timeline
- [ ] Customer portal and engineer screens in the mobile browser
- [ ] In-app and email notifications
- [ ] Service, maintenance, warranty and AMC dashboards

**Out of scope for Version 1:** ERP integration, IoT, sales, quotations, invoicing, payments, subscription pricing and metering, native mobile apps, offline capture, on-premise deployment.

### Decisions

| ID | Decision | State |
|---|---|---|
| OD-13 | Distributors work inside the manufacturer's tenant and see only their linked records | Decided |
| OD-14 | A customer of two manufacturers has separate access in each tenant | Proposed |
| OD-15 | Serial number is unique per tenant and manufacturer | Proposed |
| OD-16 | SLA clock rules as in BRD 9.7 | Proposed |
| OD-17 | Chargeable service flow as in BRD 9.6 | Proposed |
| OD-18 | NestJS backend | Proposed |
| OD-19 | Version 1 scope as in BRD section 24 | Proposed |

---

## Part 2: Instructions for Claude

Work through these steps in order. Stop wherever a step says to wait.

1. **Read `docs/BRD.md`.** Sections 8, 9, 12, 18, 22, 23 and 24 matter most. List the questions that block the Version 1 design, starting with the proposed decisions above. Do not assume answers. Wait for my reply.
2. **Propose the design:** module boundaries, database schema for Version 1, tenant and distributor access rules, API endpoints and screen list. Give trade-offs in a table. Wait for my approval.
3. **Create the setup files** in Part 3. Leave no placeholders. Put undecided items under "Open questions" in `docs/status.md`.
4. **Scaffold the code:** workspaces, Docker Compose for PostgreSQL and Redis, lint, tests and one passing test per app. Run the checks and show me the results.
5. **Split milestone M1 into small tasks** in `docs/status.md`, each with a "done when" condition and its requirement IDs. Wait for my approval before building.

### Working rules

- Build one task at a time, in milestone order. Give a short plan before changing code.
- Build only requirements tagged `V1` or `V1 part`. For `V1 part`, follow BRD 24.3. Do not build anything tagged `Later`.
- Ask before adding a dependency, changing the schema or changing a public API.
- Write tests with every feature and run them before calling a task done.
- If a check fails, show the actual error. Never report it as passing.
- Commit or push only when I ask.

---

## Part 3: Files to create

```text
machinecare/
├── CLAUDE.md
├── README.md
├── .gitignore
├── .env.example
├── docker-compose.yml
├── .claude/
│   ├── settings.json
│   ├── rules/
│   │   ├── backend.md
│   │   ├── database.md
│   │   └── frontend.md
│   └── skills/
│       ├── new-feature/SKILL.md
│       └── review/SKILL.md
├── docs/
│   ├── BRD.md
│   ├── architecture.md
│   ├── decisions.md
│   └── status.md
├── apps/
│   ├── api/src/
│   │   ├── common/          # auth, tenant context, entitlement, audit
│   │   └── modules/
│   │       ├── platform/    # tenants, users, roles, distributors, modules
│   │       ├── customers/
│   │       ├── machines/    # passport, documents, readings, timeline
│   │       ├── installation/
│   │       ├── coverage/    # warranty, AMC, coverage check
│   │       ├── service/     # tickets, SLA, work orders, estimates, parts
│   │       ├── maintenance/
│   │       ├── notifications/
│   │       └── reports/
│   └── web/src/
│       ├── components/      # shared UI
│       └── areas/           # staff, engineer, customer
└── packages/
    └── shared/              # types, enums, validation schemas
```

### CLAUDE.md

Fill in the commands after step 4, using only commands that have been run successfully.

```markdown
# TES MachineCare

Multi-tenant after-sales platform for machinery manufacturers. Version 1 covers installation, warranty, AMC, service and maintenance.

## Stack
TypeScript, NestJS, React + Vite, PostgreSQL, Prisma, Redis + BullMQ, pnpm workspaces

## Commands
- Install, dev, test, lint, migrate: <verified commands>

## Terms
- Tenant: the manufacturer that subscribes to MachineCare
- Customer: the tenant's end customer who owns or operates machines
- Distributor: an organisation inside a tenant, never a separate tenant

## Rules that must never be broken
- Every tenant-owned table has `tenant_id` and a row-level security policy.
- Tenant and distributor access come from the signed-in session, never from request input.
- Every protected endpoint checks tenant, module entitlement, then role and record access.
- Machine ID is a permanent UUID. Never derive it from a serial number or external ID.
- Silence from a machine never means Stopped or Fault.
- Turning a module off never deletes data.
- Changes to contracts, coverage, access and service records write an audit entry.

## Scope
- Build only requirements tagged `V1` or `V1 part` in `docs/BRD.md`. See section 24.
- Do not build ERP, IoT, sales, invoicing, native apps or offline capture.
- Put requirement IDs, such as FR-SRV-004, in test names.

## Working rules
- Ask before adding dependencies, changing the schema or changing a public API.
- Run tests and lint before calling a task done.
- Commit or push only when asked.

## Docs
- Requirements: `docs/BRD.md`. Read only the sections a task needs.
- Architecture: `docs/architecture.md`
- Decisions: `docs/decisions.md`
- Read `docs/status.md` before a task and update it after.
```

### .gitignore

Standard Node and TypeScript entries, plus:

```text
.env
.env.*
!.env.example
CLAUDE.local.md
.claude/settings.local.json
```

### .claude/settings.json

Add the verified test and lint commands to `allow`.

```json
{
  "permissions": {
    "allow": [],
    "deny": [
      "Read(./.env)",
      "Read(./.env.local)",
      "Read(./.env.production)"
    ]
  }
}
```

### .claude/rules/backend.md

```markdown
---
paths:
  - "apps/api/**/*"
---

# Backend rules
- Controllers validate input and call services. Business rules live in services.
- A module uses another module only through its exported service, never its tables.
- Use one error format: `code`, `message`, `details`, `requestId`.
- Use a separate error code for a missing module entitlement.
- Background jobs carry the tenant ID and are safe to run twice.
- SLA and due-date logic takes the current time as an input so it can be tested.
- Every endpoint that returns tenant data has a test proving another tenant cannot read it.
```

### .claude/rules/database.md

```markdown
---
paths:
  - "apps/api/prisma/**/*"
---

# Database rules
- UUID primary keys. Times stored in UTC.
- Foreign keys between tenant-owned tables include `tenant_id`.
- Serial number is unique on tenant, manufacturer and serial number.
- The application connects with a role that does not own the tables and cannot bypass row-level security.
- Set the tenant for each transaction, so pooled connections never carry it over.
- Readings and timeline entries store source type, observed time and recorded time.
- External system IDs go in the mapping table, not on business tables.
- Never edit an applied migration. Add a new one.
```

### .claude/rules/frontend.md

```markdown
---
paths:
  - "apps/web/**/*"
---

# Frontend rules
- Each screen shows its purpose, current status and next action first.
- Prefill customer, site, machine and contract data. Never ask for known data again.
- Engineer and customer screens are designed for a phone first.
- Hiding a button is not access control. The API always decides.
- Use plain business words in labels and messages.
- Every action shows loading, success and error states.
- Use shared components and the shared validation schemas.
```

### .claude/skills/new-feature/SKILL.md

```markdown
---
name: new-feature
description: Plan and build one MachineCare task from docs/status.md. Use when starting a new feature or task.
---

1. Read `docs/status.md`, then the BRD sections for the task's requirement IDs.
2. Confirm every requirement is tagged `V1` or `V1 part`. Stop if one is `Later`.
3. Restate the task and its "done when" condition.
4. List the files to change, schema changes and risks. Wait for approval.
5. Build with tests, including tenant and distributor isolation where data is returned.
6. Run tests and lint. Show the results.
7. Update `docs/status.md`. Record new decisions in `docs/decisions.md`.
```

### .claude/skills/review/SKILL.md

```markdown
---
name: review
description: Review current MachineCare code changes for bugs, data isolation, security and missing tests.
---

1. Read the current git diff.
2. Check tenant isolation, distributor access, module entitlement and audit entries first.
3. Then check logic errors, input validation, error handling, slow queries and missing tests.
4. Flag anything outside Version 1 scope.
5. Report in a table: severity, file and line, problem, fix.
6. Do not change code until asked.
```

### docs/architecture.md

Fill from the design approved in step 2: overview, modules, database schema, access rules, API, background jobs, files, security, deployment.

### docs/decisions.md

Start with the Decisions table in Part 1. Columns: date, decision, reason, alternatives rejected, state.

### docs/status.md

Start with this plan. The "done when" criteria are in BRD section 18.

```markdown
# Status

## In progress
M0 Design

## Milestones
| Milestone | Scope | Done when |
|---|---|---|
| M0 Design | Schema, API, key screens, pilot data sample | OD-13 to OD-19 closed and Version 1 scope approved |
| M1 Platform | Sign-in, tenants, roles, distributor access, module on/off, audit | AC-001, AC-011, AC-016 pass as automated tests |
| M2 Machine passport | Customers, sites, machines, documents, QR, import, timeline, manual readings | Pilot machine list imported and searchable by QR |
| M3 Installation and coverage | Installation, commissioning, warranty, AMC, coverage check | AC-008, AC-009, AC-017 pass |
| M4 Service | Tickets, SLA, work orders, estimates, parts used, report, notifications | AC-019, AC-021, AC-022, AC-023 pass |
| M5 Maintenance and portal | Maintenance plans, customer portal, dashboards | AC-002, AC-005, AC-018 pass; customer can raise and track a request |
| M6 Pilot release | Security, backup restore, usability tests, training | Pilot customer signs off on live use |

## Tasks
| # | Requirement IDs | Task | Done when |
|---|---|---|---|

## Done

## Open questions
- Team size and target date
- Do the pilot customer's engineers have internet access at their sites?

## Known issues
```

---

## Part 4: Prompts for daily work

**Start a session**

```text
Read docs/status.md. Tell me what is done, what is next and what is blocked.
```

**Plan a milestone**

```text
Split milestone <M2> into small tasks in docs/status.md with requirement IDs and "done when" conditions. Wait for my approval.
```

**Build a task**

```text
/new-feature <task number>
```

**Fix a bug**

```text
Bug: <what happens>
Expected: <what should happen>
Steps: <how to reproduce>
Error: <log or stack trace>
Find the root cause first. Write a failing test, then fix it.
```

**Review changes**

```text
/review
```

**Close a milestone**

```text
Check milestone <M1> against its acceptance criteria in docs/BRD.md section 18.
Show the test that proves each one. List anything missing.
```

**End a session**

```text
Update docs/status.md with what was done, what is next and any open issues.
Add any new decisions to docs/decisions.md.
```

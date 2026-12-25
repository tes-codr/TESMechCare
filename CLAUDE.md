# TES MachineCare

Multi-tenant after-sales platform for machinery manufacturers. Version 1 covers installation, warranty, AMC, service and maintenance.

## Stack
TypeScript, NestJS, React + Vite, PostgreSQL, Prisma, Redis + BullMQ, pnpm workspaces

## Commands
Verified in step 4 (Node 24, pnpm 12.29.0 through corepack, Docker Desktop running).
- Install: `pnpm install --frozen-lockfile`
- Local secrets, once: `pnpm setup:local` (creates `.env` with random values, `docker/seaweedfs/s3.json` and `docker/mailpit/auth.txt`, the local SMTP login; never prints values; refuses to overwrite `.env`). When `.env.example` gains variables: `pnpm setup:local add-missing` appends only the missing ones and never changes or prints existing values. Never read or print `.env`.
- Local services: `docker compose up -d --wait`, status `docker compose ps` (all ports on 127.0.0.1)
- All checks: `pnpm check` (lint, format check, migration check, secret check, typecheck, tests)
- Lint: `pnpm lint` · Format check: `pnpm format:check` · Typecheck: `pnpm typecheck` · Tests: `pnpm test`
- Database tests (runs only against `machinecare_test`; needs its migrations applied, and Redis and Mailpit running for the auth email tests): `pnpm test:db`
- Worker (auth email queue; needs `REDIS_URL`, `AUTH_EMAIL_KEYS`, SMTP settings, and `DATABASE_AUTH_URL` when deployed): `pnpm --filter @machinecare/api build && pnpm --filter @machinecare/api start:worker`; locally `start:worker:local` (reads `.env`). The invitation journey starts its own worker against `machinecare_test`
- Build: `pnpm --filter @machinecare/api build`, `pnpm --filter @machinecare/web build`
- Run the API locally (Node reads the repo's `.env`): `pnpm --filter @machinecare/api build && pnpm --filter @machinecare/api start:local`; the web app: `pnpm --filter @machinecare/web dev` (proxies `/api` to 127.0.0.1:3000)
- Playwright journeys (built API and web app, seeded test database; starts both servers itself): `pnpm --filter @machinecare/api seed machinecare_test`, then `pnpm --filter @machinecare/web e2e`, then `pnpm --filter @machinecare/web e2e:check` (fails if a seed password appears in any Playwright output). Browser, once: `pnpm --filter @machinecare/web exec playwright install chromium`
- Prisma Client: `pnpm --filter @machinecare/api generate` (also run by build, typecheck and test:db)
- Migrate the local development database: `pnpm --filter @machinecare/api migrate:deploy`
- Migrate the local test database: `pnpm --filter @machinecare/api migrate:deploy:test`
- Recreate the local test database from empty and apply the migrations: `pnpm db:reset-test` (refuses any database but `machinecare_test`, and any `APP_ENV` but local, test or ci)
- Seed local data (after migrating; runs again safely): `pnpm --filter @machinecare/api seed` (development database) or `... seed machinecare_test`. Refuses any other database. Seeded users sign in with `SEED_USER_PASSWORD`, the TES admin with `SEED_TES_ADMIN_PASSWORD`, both from `.env`
- New migration: `pnpm --filter @machinecare/api migrate:create --name <name>`, show the SQL for approval, then `migrate:deploy`. With no schema change Prisma still writes an empty migration; delete it.
- Migration check (part of `pnpm check`): `pnpm check:migrations` fails on an empty migration or a `noop_check` folder
- Secret check (part of `pnpm check`): `pnpm check:secrets` fails on any password or key value in a file git would commit; only `CHANGE_ME`, `${VAR}`/`$VAR` references and psql `:'name'` variables are allowed
- Never run `prisma db push` or `prisma migrate reset` outside the local database.
- Local PostgreSQL is on host port 54320, not 5432.

## Terms
- Tenant: the manufacturer that subscribes to MachineCare
- Customer: the tenant's end customer who owns or operates machines
- Distributor: an organisation inside a tenant, never a separate tenant

## Rules that must never be broken
- Every tenant-owned table has `tenant_id` and a row-level security policy. Tables with a non-standard policy are listed in `docs/architecture.md` section 3.11; adding one needs approval.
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

## Team rules (from M2, D-072)
- One branch per task, merged by pull request with green CI. Nobody pushes directly to main.
- Only one open branch at a time may contain a migration.
- M1-12 may be built alongside M2.

## Working rules
- Ask before adding dependencies, changing the schema or changing a public API.
- Show migration SQL and wait for approval before running it, including on the local database.
- Run tests and lint before calling a task done.
- Commit or push only when asked.

## Docs
- Requirements: `docs/BRD.md`. Read only the sections a task needs.
- Architecture: `docs/architecture.md`
- Decisions: `docs/decisions.md`
- Read `docs/status.md` before a task and update it after.

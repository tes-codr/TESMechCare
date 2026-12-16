# TES MachineCare

Multi-tenant after-sales platform for machinery manufacturers, their distributors, service engineers and end customers. Version 1 covers the machine passport, installation and commissioning, warranty, AMC, service, preventive maintenance and the customer portal.

## Status

Workspaces, Docker services, lint and tests are set up (step 4). M1 starts with the M1 migration once its SQL is approved. Current progress is in [docs/status.md](docs/status.md).

## Run locally

Needs Node 24, Docker Desktop and corepack (ships with Node 24).

```sh
corepack enable pnpm        # once; provides pnpm 12.29.0 from package.json
pnpm install --frozen-lockfile
pnpm setup:local            # once; creates .env with random local passwords (never printed)
docker compose up -d --wait # PostgreSQL, Redis, SeaweedFS (S3), Mailpit, on 127.0.0.1 only
pnpm --filter @machinecare/api migrate:deploy        # development database
pnpm --filter @machinecare/api migrate:deploy:test   # test database
pnpm check                  # lint, format, migration and secret checks, typecheck, tests
pnpm test:db                # database tests
```

Mailpit's inbox is at http://127.0.0.1:8025. PostgreSQL is published on 127.0.0.1:54320 and Redis on 127.0.0.1:63790, so they do not clash with other servers on the standard ports. Never commit `.env`; `pnpm setup:local` refuses to overwrite an existing one. On Windows without admin rights, run `corepack enable pnpm --install-directory "%APPDATA%\npm"` instead of the first line.

## Documents

| Document | Purpose |
|---|---|
| [docs/BRD.md](docs/BRD.md) | Business requirements (v1.5). Version 1 scope is section 24 |
| [docs/architecture.md](docs/architecture.md) | Approved design: modules, schema, access rules, API, jobs, files, security, deployment, screens |
| [docs/decisions.md](docs/decisions.md) | Every decision with its reason and rejected alternatives |
| [docs/status.md](docs/status.md) | Milestones, tasks, open questions and risks |
| [docs/M0_ANSWERS.md](docs/M0_ANSWERS.md) | Product owner's answers from the design phase |
| [PROJECT_SETUP.md](PROJECT_SETUP.md) | How this project is set up and worked on with Claude Code |
| [CLAUDE.md](CLAUDE.md) | Rules for Claude Code in this repository |

## Stack

TypeScript everywhere · NestJS (API, worker, PDF worker) · React + Vite with Mantine · PostgreSQL with row-level security · Prisma · Redis + BullMQ · S3 storage · pnpm workspaces · Vitest and Playwright · Docker

## Local configuration

Copy `.env.example` to `.env` and fill in the values. Never commit `.env`.

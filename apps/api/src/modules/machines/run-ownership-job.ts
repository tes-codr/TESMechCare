import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { AuditService } from '../../common/audit/audit.service.js';
import { createSeedClients } from '../../common/db/seed/seed-clients.js';
import { applyDueChangesEverywhere } from './ownership.job.js';
import { OwnershipRules } from './ownership.rules.js';

// `pnpm --filter @machinecare/api ownership-job [machinecare_test] [--now <ISO time>]` (M2-7):
// one pass of the hourly ownership job, for the local databases only (the seed's guard refuses
// any other). `--now` lets a Playwright journey apply a change dated tomorrow. Prints counts.

const envFile = resolve(process.cwd(), '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const args = process.argv.slice(2);
const at = args.indexOf('--now');
const now = at >= 0 ? new Date(args[at + 1] ?? '') : new Date();
if (Number.isNaN(now.getTime()))
  throw new Error('--now needs a time such as 2026-12-25T00:30:00+05:30');
const database =
  args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--now') ?? 'machinecare';
const clients = createSeedClients(database);
try {
  const result = await applyDueChangesEverywhere(
    clients.app,
    clients.platform,
    new OwnershipRules(new AuditService()),
    now,
  );
  console.log(`Ownership job on ${database} at ${now.toISOString()}: ${JSON.stringify(result)}`);
} finally {
  await Promise.all(Object.values(clients).map((c) => c.$disconnect()));
}

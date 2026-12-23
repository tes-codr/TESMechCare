import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { DbClient } from '../../common/db/prisma.js';
import { withTenant } from '../../common/db/transactions.js';
import { activeTenantIds } from '../platform/active-tenants.js';
import type { OwnershipRules, WaitingChange } from './ownership.rules.js';

// The ownership job (M2-7 rule 3, answer 1): every hour it applies the owner and operator
// changes due by then. A change's time is 00:00 on its date in the tenant's time zone, stored
// as an instant when it was scheduled. Each tenant is a separate job that carries its tenant ID;
// each change is handled in its own transaction with the machine row locked, and re-read under
// that lock, so a person acting at the same moment, a second run, or two runs at once never
// apply a change twice. A change the machine no longer fits is cancelled for review and can
// never apply (owner's change, 23-Dec-2026). The current time is an input, for tests.

export const OWNERSHIP_QUEUE = 'ownership-transfers';
/** Five past every hour. */
export const OWNERSHIP_SCHEDULE = '5 * * * *';

export interface PassResult {
  applied: number;
  cancelledForReview: number;
}

interface DueRow {
  id: string;
  machine_id: string;
  kind: 'owner' | 'operator';
  from_customer_id: string | null;
  to_customer_id: string | null;
  to_site_id: string | null;
  reason: string;
}

/** Applies one tenant's due changes; safe to run twice and at the same time. */
export async function applyDueChanges(
  app: DbClient,
  rules: OwnershipRules,
  tenantId: string,
  now: Date,
): Promise<PassResult> {
  const result: PassResult = { applied: 0, cancelledForReview: 0 };
  const due = await withTenant(
    app,
    tenantId,
    (tx) =>
      tx.$queryRaw<{ id: string; machine_id: string }[]>`
      SELECT id::text AS id, machine_id::text AS machine_id FROM app.machine_ownership_history
      WHERE applied_at IS NULL AND cancelled_at IS NULL AND kind IN ('owner', 'operator')
        AND effective_at <= ${now}::timestamptz
      ORDER BY effective_at, id`,
  );
  for (const { id, machine_id: machineId } of due) {
    const outcome = await withTenant(app, tenantId, async (tx) => {
      const m = await rules.lockMachine(tx, machineId);
      // Re-read under the machine's lock: another run may have applied or cancelled it.
      const rows = await tx.$queryRaw<DueRow[]>`
        SELECT id::text AS id, machine_id::text AS machine_id, kind,
               from_customer_id::text AS from_customer_id, to_customer_id::text AS to_customer_id,
               to_site_id::text AS to_site_id, reason
        FROM app.machine_ownership_history
        WHERE id = ${id}::uuid AND applied_at IS NULL AND cancelled_at IS NULL`;
      const row = rows[0];
      if (!m || !row) return 'skipped';
      const change: WaitingChange = {
        id: row.id,
        machineId: row.machine_id,
        kind: row.kind,
        fromCustomerId: row.from_customer_id,
        toCustomerId: row.to_customer_id,
        toSiteId: row.to_site_id,
        reason: row.reason,
      };
      const why = await rules.stale(tx, m, change);
      if (why !== null) {
        await rules.cancelForReview(tx, tenantId, m, change, why, now);
        return 'review';
      }
      const plan = await rules.plan(tx, m, change);
      if (!plan.ok) {
        await rules.cancelForReview(tx, tenantId, m, change, plan.why, now);
        return 'review';
      }
      await rules.apply(tx, { tenantId, userId: null }, m, change, plan.next, now);
      return 'applied';
    });
    if (outcome === 'applied') result.applied += 1;
    if (outcome === 'review') result.cancelledForReview += 1;
  }
  return result;
}

/** One pass over every active tenant (the local command; the queue does it per tenant). */
export async function applyDueChangesEverywhere(
  app: DbClient,
  platform: DbClient,
  rules: OwnershipRules,
  now: Date,
): Promise<PassResult> {
  const total: PassResult = { applied: 0, cancelledForReview: 0 };
  for (const tenantId of await activeTenantIds(platform)) {
    const r = await applyDueChanges(app, rules, tenantId, now);
    total.applied += r.applied;
    total.cancelledForReview += r.cancelledForReview;
  }
  return total;
}

export interface RunningOwnershipQueue {
  close(): Promise<void>;
}

const connection = (url: string): Redis => new Redis(url, { maxRetriesPerRequest: null });

/**
 * Every hour, a sweep queues one job per active tenant (job ID: tenant and hour, so a repeated
 * sweep adds nothing); each job applies that tenant's due changes.
 */
export async function startOwnershipJob(options: {
  redisUrl: string;
  app: DbClient;
  platform: DbClient;
  rules: OwnershipRules;
  prefix?: string;
}): Promise<RunningOwnershipQueue> {
  const prefix = options.prefix !== undefined ? { prefix: options.prefix } : {};
  const queue = new Queue(OWNERSHIP_QUEUE, { connection: connection(options.redisUrl), ...prefix });
  const worker = new Worker<{ tenantId?: string }>(
    OWNERSHIP_QUEUE,
    async (job) => {
      if (job.name === 'apply' && job.data.tenantId) {
        await applyDueChanges(options.app, options.rules, job.data.tenantId, new Date());
      } else if (job.name === 'sweep') {
        const hour = new Date().toISOString().slice(0, 13);
        for (const tenantId of await activeTenantIds(options.platform)) {
          await queue.add(
            'apply',
            { tenantId },
            {
              jobId: `apply-${tenantId}-${hour}`,
              attempts: 1,
              removeOnComplete: true,
              removeOnFail: true,
            },
          );
        }
      }
    },
    { connection: connection(options.redisUrl), concurrency: 2, ...prefix },
  );
  await queue.upsertJobScheduler(
    'ownership-sweep',
    { pattern: OWNERSHIP_SCHEDULE },
    { name: 'sweep' },
  );
  return {
    async close() {
      await worker.close();
      await queue.close();
    },
  };
}

import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { DbClient } from '../../common/db/prisma.js';
import type { ObjectStorage } from '../../common/storage/object-storage.js';
import type { ImportPlanner } from './import-planner.js';
import { runDryRun } from './imports.service.js';

// The import queue (M2-10 rule 2): each job carries its tenant and batch; the dry run is safe
// to run twice (runDryRun). BullMQ never retries a job: a batch left `validating` by a crash is
// queued again by starting the import again (the same ID gives the same batch).

export const IMPORT_QUEUE = 'imports';

const connection = (url: string): Redis => new Redis(url, { maxRetriesPerRequest: null });

export function createImportQueue(redisUrl: string, prefix?: string): Queue {
  return new Queue(IMPORT_QUEUE, {
    connection: connection(redisUrl),
    ...(prefix !== undefined && { prefix }),
  });
}

/** Call after the batch's transaction has committed. */
export async function enqueueImport(
  queue: Queue,
  tenantId: string,
  batchId: string,
): Promise<void> {
  await queue.add(
    'dry-run',
    { tenantId, batchId },
    { jobId: `dry-run-${batchId}`, attempts: 1, removeOnComplete: true, removeOnFail: true },
  );
}

export async function startImportWorker(options: {
  redisUrl: string;
  app: DbClient;
  storage: ObjectStorage;
  planner: ImportPlanner;
  prefix?: string;
}): Promise<{ close(): Promise<void> }> {
  const worker = new Worker<{ tenantId?: string; batchId?: string }>(
    IMPORT_QUEUE,
    async (job) => {
      if (job.data.tenantId && job.data.batchId) {
        await runDryRun(
          options.app,
          options.storage,
          options.planner,
          job.data.tenantId,
          job.data.batchId,
        );
      }
    },
    {
      connection: connection(options.redisUrl),
      concurrency: 1,
      ...(options.prefix !== undefined && { prefix: options.prefix }),
    },
  );
  return { close: () => worker.close() };
}

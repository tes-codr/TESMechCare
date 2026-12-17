import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { AuthEmailProcessor } from './processor.js';

// The global auth-email queue (D-049, D-069). Jobs carry only the row ID. BullMQ never retries
// a job (attempts: 1): next_attempt_at in the row is the only retry schedule, and the sweep
// re-queues due rows every minute, so a lost or failed job costs at most a minute. One job ID
// per row means a row is never in the queue twice.

export const AUTH_EMAIL_QUEUE = 'auth-email';
export const SWEEP_EVERY_MS = 60_000;
export const EXPIRE_EVERY_MS = 5 * 60_000;

export interface AuthEmailQueueOptions {
  redisUrl: string;
  /** Key prefix in Redis; tests use their own. */
  prefix?: string;
}

const connection = (url: string): Redis => new Redis(url, { maxRetriesPerRequest: null });

export function createAuthEmailQueue(options: AuthEmailQueueOptions): Queue {
  return new Queue(AUTH_EMAIL_QUEUE, {
    connection: connection(options.redisUrl),
    ...(options.prefix !== undefined && { prefix: options.prefix }),
  });
}

/** Call after the transaction that queued the row has committed. */
export async function enqueueAuthEmail(queue: Queue, id: string): Promise<void> {
  await queue.add(
    'send',
    { id },
    { jobId: `send-${id}`, attempts: 1, removeOnComplete: true, removeOnFail: true },
  );
}

export interface RunningAuthEmailQueue {
  queue: Queue;
  worker: Worker;
  close(): Promise<void>;
}

/** Starts the worker with the sweep (every minute) and the expiry job (every 5 minutes). */
export async function startAuthEmailWorker(
  options: AuthEmailQueueOptions & { processor: AuthEmailProcessor; concurrency?: number },
): Promise<RunningAuthEmailQueue> {
  const queue = createAuthEmailQueue(options);
  const worker = new Worker<{ id?: string }>(
    AUTH_EMAIL_QUEUE,
    async (job) => {
      if (job.name === 'send' && job.data.id) await options.processor.process(job.data.id);
      else if (job.name === 'sweep')
        await options.processor.sweep((id) => enqueueAuthEmail(queue, id));
      else if (job.name === 'expire') await options.processor.expire();
    },
    {
      connection: connection(options.redisUrl),
      concurrency: options.concurrency ?? 5,
      ...(options.prefix !== undefined && { prefix: options.prefix }),
    },
  );
  await queue.upsertJobScheduler('auth-email-sweep', { every: SWEEP_EVERY_MS }, { name: 'sweep' });
  await queue.upsertJobScheduler(
    'auth-email-expire',
    { every: EXPIRE_EVERY_MS },
    { name: 'expire' },
  );
  return {
    queue,
    worker,
    async close() {
      await worker.close();
      await queue.close();
    },
  };
}

import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createDbClient, type DbClient } from '../db/prisma.js';
import { testDatabaseUrl, testPools } from '../db/testing/test-databases.js';
import { AuthEmailKeyring } from './keyring.js';
import {
  type Mailer,
  type OutgoingEmail,
  PermanentEmailError,
  TemporaryEmailError,
  smtpMailer,
} from './mailer.js';
import { type QueueAuthEmail, queueAuthEmail } from './outbox.js';
import {
  type AuthEmailLogEntry,
  AuthEmailProcessor,
  MAX_ATTEMPTS,
  type ProcessOutcome,
} from './processor.js';
import { enqueueAuthEmail, startAuthEmailWorker } from './queue.js';

// M1-5 (d), D-049, D-060 (5), D-069: the auth email queue against the real database, with a
// test mailer, and end to end through BullMQ (local Redis) and Mailpit.

const REDIS_URL = 'redis://127.0.0.1:63790';
const MAILPIT_API = 'http://127.0.0.1:8025/api/v1';
const APP_URL = 'http://localhost:5173';

const pools = testPools();
type TestPool = (typeof pools)['app'];
const client = (role: 'app' | 'auth' | 'platform', max = 2): DbClient =>
  createDbClient({ connectionString: testDatabaseUrl(role), maxConnections: max });
const app = client('app');
const platform = client('platform');
const auth = client('auth', 4);
const keyring = AuthEmailKeyring.parse(`k1:${randomBytes(32).toString('base64')}`);
const created: string[] = [];

afterAll(async () => {
  await retireRows();
  await Promise.all([app.$disconnect(), platform.$disconnect(), auth.$disconnect()]);
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

/** Ends this file's unfinished rows, so later runs' sweeps never see them. */
async function retireRows(): Promise<void> {
  await pools.auth.query(
    `UPDATE app.auth_email_outbox SET payload_enc = NULL, failed_at = now()
     WHERE id = ANY($1::uuid[]) AND sent_at IS NULL AND failed_at IS NULL`,
    [created],
  );
}

const address = () => `user-${randomUUID()}@example.test`;
const hour = () => new Date(Date.now() + 3_600_000);

async function queue(db: DbClient, email: QueueAuthEmail): Promise<string> {
  const id = await db.$transaction((tx) => queueAuthEmail(tx, keyring, email));
  created.push(id);
  return id;
}

const resetEmail = (token = randomBytes(24).toString('base64url')): QueueAuthEmail => ({
  kind: 'password_reset',
  toEmail: address(),
  token,
  tokenExpiresAt: hour(),
});

interface RowState {
  attempts: number;
  sent: boolean;
  failed: boolean;
  has_payload: boolean;
  due_in: number;
}

async function state(id: string): Promise<RowState> {
  const { rows } = await pools.auth.query<RowState>(
    `SELECT attempts, sent_at IS NOT NULL AS sent, failed_at IS NOT NULL AS failed,
            payload_enc IS NOT NULL AS has_payload,
            round(extract(epoch FROM next_attempt_at - now()))::int AS due_in
     FROM app.auth_email_outbox WHERE id = $1`,
    [id],
  );
  if (!rows[0]) throw new Error('row not found');
  return rows[0];
}

/** Moves the row's next attempt into the past, as if its wait or claim had run out. */
const makeDue = (id: string) =>
  pools.auth.query(
    `UPDATE app.auth_email_outbox SET next_attempt_at = now() - interval '1 second' WHERE id = $1`,
    [id],
  );

class TestMailer implements Mailer {
  sent: OutgoingEmail[] = [];
  behaviour: (email: OutgoingEmail) => Promise<void> = async () => undefined;
  async send(email: OutgoingEmail): Promise<void> {
    await this.behaviour(email);
    this.sent.push(email);
  }
}

function processor(mailer: Mailer, log: AuthEmailLogEntry[] = [], sendTimeoutMs?: number) {
  return new AuthEmailProcessor({
    auth,
    keyring,
    mailer,
    appUrl: APP_URL,
    log: (entry) => log.push(entry),
    ...(sendTimeoutMs !== undefined && { sendTimeoutMs }),
  });
}

describe('who may queue what (D-069)', () => {
  const rawInsert = (pool: TestPool, kind: string, payload: Buffer | null, expires: boolean) =>
    pool.query(
      `INSERT INTO app.auth_email_outbox (id, kind, to_email, payload_enc, payload_key_id, token_expires_at)
       VALUES ($1, $2, $3, $4, $5, CASE WHEN $6 THEN now() + interval '1 hour' END)`,
      [randomUUID(), kind, address(), payload, payload ? 'k1' : null, expires],
    );
  const blob = Buffer.from([1, 2, 3]);

  it('mc_app and mc_platform queue only invitations, which need a payload', async () => {
    for (const db of [app, platform]) {
      const id = await queue(db, {
        kind: 'invitation',
        toEmail: address(),
        token: 't',
        tokenExpiresAt: hour(),
      });
      expect(await state(id)).toMatchObject({ attempts: 0, sent: false, has_payload: true });
    }
    for (const pool of [pools.app, pools.platform]) {
      await expect(rawInsert(pool, 'invitation', null, true)).rejects.toThrow(/row-level security/);
      await expect(rawInsert(pool, 'password_reset', blob, true)).rejects.toThrow(
        /row-level security/,
      );
      await expect(rawInsert(pool, 'email_change_confirm', blob, true)).rejects.toThrow(
        /row-level security/,
      );
      await expect(rawInsert(pool, 'mfa_reset_notice', null, false)).rejects.toThrow(
        /row-level security/,
      );
    }
  });

  it('mc_auth queues only its own kinds; its link emails need a payload', async () => {
    await queue(auth, resetEmail());
    await queue(auth, {
      kind: 'email_change_confirm',
      toEmail: address(),
      token: 't',
      tokenExpiresAt: hour(),
    });
    await queue(auth, { kind: 'email_change_notice', toEmail: address() });
    await queue(auth, { kind: 'mfa_reset_notice', toEmail: address() });
    await expect(rawInsert(pools.auth, 'invitation', blob, true)).rejects.toThrow(
      /row-level security/,
    );
    await expect(rawInsert(pools.auth, 'password_reset', null, true)).rejects.toThrow(
      /row-level security/,
    );
    await expect(rawInsert(pools.auth, 'email_change_confirm', null, true)).rejects.toThrow(
      /row-level security/,
    );
  });

  it('inserters cannot set delivery columns, read rows back, or change them', async () => {
    await expect(
      pools.app.query(
        `INSERT INTO app.auth_email_outbox (kind, to_email, payload_enc, payload_key_id, token_expires_at, attempts)
         VALUES ('invitation', 'x@example.test', '\\x01', 'k1', now() + interval '1 hour', 5)`,
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      pools.auth.query(
        `INSERT INTO app.auth_email_outbox (kind, to_email, token_expires_at, next_attempt_at)
         VALUES ('mfa_reset_notice', 'x@example.test', NULL, now() + interval '1 day')`,
      ),
    ).rejects.toMatchObject({ code: '42501' });
    for (const pool of [pools.app, pools.platform]) {
      await expect(
        pool.query('SELECT id FROM app.auth_email_outbox LIMIT 1'),
      ).rejects.toMatchObject({
        code: '42501',
      });
      await expect(
        pool.query('UPDATE app.auth_email_outbox SET attempts = 0 WHERE false'),
      ).rejects.toMatchObject({ code: '42501' });
    }
    await expect(
      pools.dispatch.query('SELECT id FROM app.auth_email_outbox LIMIT 1'),
    ).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('mc_auth can only move a row forward (trigger)', async () => {
    const id = await queue(auth, resetEmail());
    const update = (set: string) =>
      pools.auth.query(`UPDATE app.auth_email_outbox SET ${set} WHERE id = $1`, [id]);
    await expect(update(`payload_enc = '\\x02'`)).rejects.toThrow(/can only be removed/);
    await update('attempts = 2');
    await expect(update('attempts = 1')).rejects.toThrow(/cannot decrease/);
    await update('payload_enc = NULL, sent_at = now()');
    await expect(update('sent_at = NULL')).rejects.toThrow(/cannot change once set/);
    await expect(update(`failed_at = now()`)).rejects.toMatchObject({ code: '23514' });
  });
});

describe('sending (D-049, D-069)', () => {
  it('sends a link email once and removes the payload', async () => {
    const token = randomBytes(24).toString('base64url');
    const email = resetEmail(token);
    const id = await queue(auth, email);
    const mailer = new TestMailer();
    expect(await processor(mailer).process(id)).toBe('sent');
    expect(mailer.sent).toHaveLength(1);
    expect(mailer.sent[0]?.to).toBe(email.toEmail);
    expect(mailer.sent[0]?.text).toContain(`${APP_URL}/reset-password#token=${token}`);
    expect(await state(id)).toMatchObject({
      attempts: 1,
      sent: true,
      failed: false,
      has_payload: false,
    });
    expect(await processor(mailer).process(id)).toBe('not_claimed');
    expect(mailer.sent).toHaveLength(1);
  });

  it('sends a notice that has no payload', async () => {
    const id = await queue(auth, { kind: 'mfa_reset_notice', toEmail: address() });
    const mailer = new TestMailer();
    expect(await processor(mailer).process(id)).toBe('sent');
    expect(mailer.sent[0]?.subject).toMatch(/two-step sign-in was reset/);
  });

  it('no transaction is open while the email is being sent', async () => {
    const openTransactions = async () => {
      const { rows } = await pools.auth.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM pg_stat_activity
         WHERE usename = current_user AND pid <> pg_backend_pid()
           AND state LIKE 'idle in transaction%'`,
      );
      return rows[0]?.n ?? -1;
    };
    // Control: the check sees a transaction left open on another mc_auth connection.
    const controlPools = testPools();
    const control = await controlPools.auth.connect();
    try {
      await control.query('BEGIN');
      await control.query('SELECT 1');
      expect(await openTransactions()).toBe(1);
      await control.query('ROLLBACK');
    } finally {
      control.release();
      await Promise.all(Object.values(controlPools).map((p) => p.end()));
    }

    const id = await queue(auth, resetEmail());
    const mailer = new TestMailer();
    let duringSend = -1;
    mailer.behaviour = async () => {
      duringSend = await openTransactions();
    };
    expect(await processor(mailer).process(id)).toBe('sent');
    expect(duringSend).toBe(0);
  });

  it('two workers on the same row send it once', async () => {
    const id = await queue(auth, resetEmail());
    const mailer = new TestMailer();
    const outcomes = await Promise.all([
      processor(mailer).process(id),
      processor(mailer).process(id),
    ]);
    expect(outcomes.sort()).toEqual(['not_claimed', 'sent']);
    expect(mailer.sent).toHaveLength(1);
  });

  it('a temporary failure waits 30 seconds, and the log holds no token, payload or address', async () => {
    const token = randomBytes(24).toString('base64url');
    const email = resetEmail(token);
    const id = await queue(auth, email);
    const mailer = new TestMailer();
    mailer.behaviour = async () => {
      throw new TemporaryEmailError('smtp_temporary', 451);
    };
    const log: AuthEmailLogEntry[] = [];
    expect(await processor(mailer, log).process(id)).toBe('retry');
    const after = await state(id);
    expect(after).toMatchObject({ attempts: 1, sent: false, failed: false, has_payload: true });
    expect(after.due_in).toBeGreaterThanOrEqual(28);
    expect(after.due_in).toBeLessThanOrEqual(31);
    expect(log).toEqual([
      {
        event: 'auth_email.retry',
        id,
        kind: 'password_reset',
        attempt: 1,
        reason: 'smtp_temporary',
        responseCode: 451,
      },
    ]);
    const text = JSON.stringify(log);
    expect(text.includes(token) || text.includes(email.toEmail)).toBe(false);
  });

  it('a row waiting for its next attempt is not re-queued or claimed', async () => {
    const id = await queue(auth, resetEmail());
    const mailer = new TestMailer();
    mailer.behaviour = async () => {
      throw new TemporaryEmailError('connection');
    };
    expect(await processor(mailer).process(id)).toBe('retry');
    const queued: string[] = [];
    await processor(mailer).sweep(async (rowId) => {
      queued.push(rowId);
    });
    expect(queued).not.toContain(id);
    expect(await processor(mailer).process(id)).toBe('not_claimed');
    // Once due again, the sweep queues it.
    await makeDue(id);
    queued.length = 0;
    await processor(mailer).sweep(async (rowId) => {
      queued.push(rowId);
    });
    expect(queued).toContain(id);
  });

  it(`after ${MAX_ATTEMPTS} temporary failures the row ends failed without its payload`, async () => {
    const id = await queue(auth, resetEmail());
    const mailer = new TestMailer();
    mailer.behaviour = async () => {
      throw new TemporaryEmailError('smtp_temporary', 421);
    };
    const outcomes: ProcessOutcome[] = [];
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
      outcomes.push(await processor(mailer).process(id));
      await makeDue(id);
    }
    expect(outcomes).toEqual([...Array(MAX_ATTEMPTS - 1).fill('retry'), 'failed']);
    expect(await state(id)).toMatchObject({
      attempts: MAX_ATTEMPTS,
      failed: true,
      has_payload: false,
    });
    expect(await processor(mailer).process(id)).toBe('not_claimed');
  });

  it('a permanent rejection fails at once and removes the payload', async () => {
    const id = await queue(auth, resetEmail());
    const mailer = new TestMailer();
    mailer.behaviour = async () => {
      throw new PermanentEmailError(550);
    };
    const log: AuthEmailLogEntry[] = [];
    expect(await processor(mailer, log).process(id)).toBe('failed');
    expect(await state(id)).toMatchObject({ attempts: 1, failed: true, has_payload: false });
    expect(log[0]).toMatchObject({
      event: 'auth_email.failed',
      reason: 'smtp_permanent',
      responseCode: 550,
    });
  });

  it('a send that takes too long counts as a temporary failure', async () => {
    const id = await queue(auth, resetEmail());
    const mailer = new TestMailer();
    mailer.behaviour = () => new Promise(() => undefined);
    const log: AuthEmailLogEntry[] = [];
    expect(await processor(mailer, log, 100).process(id)).toBe('retry');
    expect(log[0]).toMatchObject({ event: 'auth_email.retry', reason: 'timeout' });
  });

  it('a late worker cannot record a result over a newer one', async () => {
    const id = await queue(auth, resetEmail());
    let release: () => void = () => undefined;
    const slow = new TestMailer();
    slow.behaviour = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const late = processor(slow).process(id);
    // Wait until the slow worker has claimed (attempt 1), then let its claim run out.
    for (let i = 0; i < 50 && (await state(id)).attempts === 0; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    await makeDue(id);
    const fast = new TestMailer();
    expect(await processor(fast).process(id)).toBe('sent');
    release();
    expect(await late).toBe('stale');
    expect(await state(id)).toMatchObject({ attempts: 2, sent: true, has_payload: false });
    // At least once: both workers sent; the link still works only once.
    expect(fast.sent.length + slow.sent.length).toBe(2);
  });

  it('a crash after claiming is recovered once the claim runs out', async () => {
    const id = await queue(auth, resetEmail());
    const mailer = new TestMailer();
    expect(await processor(mailer).claim(id)).toBeDefined(); // the worker stops here
    expect((await state(id)).due_in).toBeGreaterThan(100);
    const queued: string[] = [];
    await processor(mailer).sweep(async (rowId) => {
      queued.push(rowId);
    });
    expect(queued).not.toContain(id);
    await makeDue(id);
    await processor(mailer).sweep(async (rowId) => {
      queued.push(rowId);
    });
    expect(queued).toContain(id);
    expect(await processor(mailer).process(id)).toBe('sent');
    expect(await state(id)).toMatchObject({ attempts: 2, sent: true });
  });

  it('the sweep fails a row whose attempts are used up once its last claim runs out', async () => {
    const id = await queue(auth, resetEmail());
    await pools.auth.query(
      `UPDATE app.auth_email_outbox SET attempts = $2, next_attempt_at = now() + interval '2 minutes'
       WHERE id = $1`,
      [id, MAX_ATTEMPTS],
    );
    const mailer = new TestMailer();
    await processor(mailer).sweep(async () => undefined);
    expect(await state(id)).toMatchObject({ failed: false, has_payload: true });
    await makeDue(id);
    await processor(mailer).sweep(async () => undefined);
    expect(await state(id)).toMatchObject({ failed: true, has_payload: false });
    expect(mailer.sent).toHaveLength(0);
  });

  it('an expired row is never sent and ends failed without its payload (D-060 5)', async () => {
    const id = await queue(auth, {
      ...resetEmail(),
      tokenExpiresAt: new Date(Date.now() - 60_000),
    });
    const mailer = new TestMailer();
    expect(await processor(mailer).process(id)).toBe('not_claimed');
    expect(await processor(mailer).expire()).toBeGreaterThanOrEqual(1);
    expect(await state(id)).toMatchObject({ sent: false, failed: true, has_payload: false });
    expect(mailer.sent).toHaveLength(0);
  });

  it('a payload copied into another row is never sent', async () => {
    const original = await queue(auth, resetEmail());
    const { rows } = await pools.auth.query<{ payload_enc: Buffer }>(
      'SELECT payload_enc FROM app.auth_email_outbox WHERE id = $1',
      [original],
    );
    const copy = randomUUID();
    created.push(copy);
    await pools.auth.query(
      `INSERT INTO app.auth_email_outbox (id, kind, to_email, payload_enc, payload_key_id, token_expires_at)
       VALUES ($1, 'password_reset', $2, $3, 'k1', now() + interval '1 hour')`,
      [copy, address(), rows[0]?.payload_enc],
    );
    const mailer = new TestMailer();
    const log: AuthEmailLogEntry[] = [];
    expect(await processor(mailer, log).process(copy)).toBe('failed');
    expect(mailer.sent).toHaveLength(0);
    expect(log[0]).toMatchObject({ reason: 'payload_unreadable' });
  });
});

describe('end to end: BullMQ, Redis and Mailpit (D-049)', () => {
  it('an invitation queued by mc_app reaches Mailpit with its link, and the payload is removed', async () => {
    // So the worker's first sweep finds only this test's row: earlier test files leave
    // unsent rows (encrypted with their own test keyrings) in the test database.
    await pools.auth.query(
      `UPDATE app.auth_email_outbox SET payload_enc = NULL, failed_at = now()
       WHERE sent_at IS NULL AND failed_at IS NULL`,
    );
    const token = randomBytes(24).toString('base64url');
    const to = address();
    const id = await queue(app, {
      kind: 'invitation',
      toEmail: to,
      token,
      tokenExpiresAt: hour(),
      data: { tenantName: 'Acme Machines' },
    });
    const running = await startAuthEmailWorker({
      redisUrl: REDIS_URL,
      prefix: `mc-test-${randomUUID()}`,
      processor: new AuthEmailProcessor({
        auth,
        keyring,
        mailer: smtpMailer({
          host: '127.0.0.1',
          port: 1025,
          from: 'MachineCare <no-reply@machinecare.local>',
        }),
        appUrl: APP_URL,
      }),
    });
    try {
      await enqueueAuthEmail(running.queue, id);
      let row = await state(id);
      for (let i = 0; i < 100 && !row.sent && !row.failed; i++) {
        await new Promise((r) => setTimeout(r, 100));
        row = await state(id);
      }
      expect(row).toMatchObject({ sent: true, has_payload: false, attempts: 1 });

      const search = await fetch(`${MAILPIT_API}/search?query=${encodeURIComponent(`to:"${to}"`)}`);
      const found = (await search.json()) as { messages: { ID: string; Subject: string }[] };
      expect(found.messages).toHaveLength(1);
      expect(found.messages[0]?.Subject).toBe('You are invited to Acme Machines on MachineCare');
      const message = (await (
        await fetch(`${MAILPIT_API}/message/${found.messages[0]?.ID}`)
      ).json()) as {
        Text: string;
      };
      expect(message.Text).toContain(`${APP_URL}/accept-invitation#token=${token}`);
    } finally {
      await running.queue.obliterate({ force: true });
      await running.close();
    }
  });
});

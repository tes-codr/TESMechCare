import { Logger } from '@nestjs/common';
import type { DbClient } from '../db/prisma.js';
import { type AuthEmailKeyring, PayloadUnreadableError, payloadAad } from './keyring.js';
import { PermanentEmailError, type Mailer, TemporaryEmailError } from './mailer.js';
import { type AuthEmailKind, type AuthEmailPayload, composeAuthEmail } from './messages.js';

// Sends queued sign-in emails as mc_auth (D-049, D-069). Each step is one short statement on
// its own, so no transaction is ever open while an email is being sent:
// 1. Claim: attempts + 1 and next_attempt_at = now() + 2 minutes, only if the row is unsent,
//    not failed, not expired, due, and has attempts left. No row back: nothing to do.
// 2. Send with a 30-second limit.
// 3. Record the result only if attempts still equals the claimed number, so a worker whose
//    claim ran out cannot overwrite a newer one.
// next_attempt_at is the only retry schedule (BullMQ never retries). Delivery is at least
// once: a crash after sending and before recording sends the same link again on the next
// claim, which is safe because every link works once.

export const MAX_ATTEMPTS = 8;
export const CLAIM_SECONDS = 120;
export const SEND_TIMEOUT_MS = 30_000;

/** Wait after the given failed attempt: 30 seconds, doubling, at most 30 minutes. */
export function retryDelaySeconds(attempt: number): number {
  return Math.min(30 * 2 ** Math.max(attempt - 1, 0), 1_800);
}

export type ProcessOutcome = 'not_claimed' | 'sent' | 'retry' | 'failed' | 'stale';

/** What is logged: row ID, kind, attempt and a reason code. Never a token, payload or address. */
export interface AuthEmailLogEntry {
  event: 'auth_email.sent' | 'auth_email.retry' | 'auth_email.failed' | 'auth_email.stale';
  id: string;
  kind: string;
  attempt: number;
  reason?: string;
  responseCode?: number;
}

interface ClaimedRow {
  id: string;
  kind: AuthEmailKind;
  to_email: string;
  payload_enc: Uint8Array | null;
  payload_key_id: string | null;
  attempts: number;
}

export interface AuthEmailProcessorOptions {
  /** The mc_auth client. */
  auth: DbClient;
  keyring: AuthEmailKeyring;
  mailer: Mailer;
  appUrl: string;
  sendTimeoutMs?: number;
  log?: (entry: AuthEmailLogEntry) => void;
}

const logger = new Logger('AuthEmail');
const defaultLog = (entry: AuthEmailLogEntry): void =>
  entry.event === 'auth_email.failed' ? logger.warn(entry) : logger.log(entry);

function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TemporaryEmailError('timeout')), ms);
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export class AuthEmailProcessor {
  private readonly auth: DbClient;
  private readonly log: (entry: AuthEmailLogEntry) => void;
  private readonly sendTimeoutMs: number;

  constructor(private readonly options: AuthEmailProcessorOptions) {
    this.auth = options.auth;
    this.log = options.log ?? defaultLog;
    this.sendTimeoutMs = options.sendTimeoutMs ?? SEND_TIMEOUT_MS;
  }

  /** Claims, sends and records one row. Never throws for an email failure. */
  async process(id: string): Promise<ProcessOutcome> {
    const row = await this.claim(id);
    if (!row) return 'not_claimed';

    let email: { subject: string; text: string };
    try {
      email = composeAuthEmail(row.kind, this.readPayload(row), this.options.appUrl);
    } catch (error) {
      const reason =
        error instanceof PayloadUnreadableError ? 'payload_unreadable' : 'payload_invalid';
      return this.fail(row, reason);
    }

    try {
      await withTimeout(
        this.options.mailer.send({ to: row.to_email, ...email }),
        this.sendTimeoutMs,
      );
    } catch (error) {
      if (error instanceof PermanentEmailError) {
        return this.fail(row, 'smtp_permanent', error.responseCode);
      }
      const temporary = error instanceof TemporaryEmailError ? error : undefined;
      const reason = temporary?.reason ?? 'send_error';
      if (row.attempts >= MAX_ATTEMPTS)
        return this.fail(row, `${reason}_attempts_used`, temporary?.responseCode);
      return this.retry(row, reason, temporary?.responseCode);
    }

    const recorded = await this.auth.$executeRaw`
      UPDATE app.auth_email_outbox SET sent_at = now(), payload_enc = NULL
      WHERE id = ${row.id}::uuid AND attempts = ${row.attempts}::int
        AND sent_at IS NULL AND failed_at IS NULL`;
    return this.outcome(row, recorded, 'sent');
  }

  /** Step 1 on its own (also used by tests to simulate a worker that stops after claiming). */
  async claim(id: string): Promise<ClaimedRow | undefined> {
    const rows = await this.auth.$queryRaw<ClaimedRow[]>`
      UPDATE app.auth_email_outbox
      SET attempts = attempts + 1, next_attempt_at = now() + make_interval(secs => ${CLAIM_SECONDS}::int)
      WHERE id = ${id}::uuid AND sent_at IS NULL AND failed_at IS NULL
        AND (token_expires_at IS NULL OR token_expires_at > now())
        AND next_attempt_at <= now() AND attempts < ${MAX_ATTEMPTS}::int
      RETURNING id::text AS id, kind, to_email::text AS to_email, payload_enc, payload_key_id, attempts`;
    return rows[0];
  }

  /**
   * Every minute: fails rows whose attempts are used up and whose last claim has run out,
   * then hands every due row to `enqueue`. A row waiting for its next attempt is left alone.
   */
  async sweep(enqueue: (id: string) => Promise<void>): Promise<{ queued: number; failed: number }> {
    const failed = await this.auth.$executeRaw`
      UPDATE app.auth_email_outbox SET failed_at = now(), payload_enc = NULL
      WHERE sent_at IS NULL AND failed_at IS NULL
        AND attempts >= ${MAX_ATTEMPTS}::int AND next_attempt_at <= now()`;
    const due = await this.auth.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM app.auth_email_outbox
      WHERE sent_at IS NULL AND failed_at IS NULL AND next_attempt_at <= now()
        AND attempts < ${MAX_ATTEMPTS}::int
        AND (token_expires_at IS NULL OR token_expires_at > now())
      ORDER BY next_attempt_at LIMIT 500`;
    for (const { id } of due) await enqueue(id);
    return { queued: due.length, failed };
  }

  /** Every 5 minutes: an unsent row whose link has expired loses its payload and ends failed. */
  async expire(): Promise<number> {
    return this.auth.$executeRaw`
      UPDATE app.auth_email_outbox SET payload_enc = NULL, failed_at = now()
      WHERE sent_at IS NULL AND failed_at IS NULL AND token_expires_at <= now()`;
  }

  private readPayload(row: ClaimedRow): AuthEmailPayload | null {
    if (row.payload_enc === null) return null;
    if (row.payload_key_id === null) throw new PayloadUnreadableError('no key id');
    const plain = this.options.keyring.decrypt(
      row.payload_key_id,
      Buffer.from(row.payload_enc),
      payloadAad({ id: row.id, kind: row.kind, toEmail: row.to_email }),
    );
    return JSON.parse(plain.toString('utf8')) as AuthEmailPayload;
  }

  private async retry(
    row: ClaimedRow,
    reason: string,
    responseCode?: number,
  ): Promise<ProcessOutcome> {
    const recorded = await this.auth.$executeRaw`
      UPDATE app.auth_email_outbox
      SET next_attempt_at = now() + make_interval(secs => ${retryDelaySeconds(row.attempts)}::int)
      WHERE id = ${row.id}::uuid AND attempts = ${row.attempts}::int
        AND sent_at IS NULL AND failed_at IS NULL`;
    return this.outcome(row, recorded, 'retry', reason, responseCode);
  }

  private async fail(
    row: ClaimedRow,
    reason: string,
    responseCode?: number,
  ): Promise<ProcessOutcome> {
    const recorded = await this.auth.$executeRaw`
      UPDATE app.auth_email_outbox SET failed_at = now(), payload_enc = NULL
      WHERE id = ${row.id}::uuid AND attempts = ${row.attempts}::int
        AND sent_at IS NULL AND failed_at IS NULL`;
    return this.outcome(row, recorded, 'failed', reason, responseCode);
  }

  private outcome(
    row: ClaimedRow,
    recorded: number,
    outcome: 'sent' | 'retry' | 'failed',
    reason?: string,
    responseCode?: number,
  ): ProcessOutcome {
    const result: ProcessOutcome = recorded === 1 ? outcome : 'stale';
    this.log({
      event: `auth_email.${result}` as AuthEmailLogEntry['event'],
      id: row.id,
      kind: row.kind,
      attempt: row.attempts,
      ...(reason !== undefined && { reason }),
      ...(responseCode !== undefined && { responseCode }),
    });
    return result;
  }
}

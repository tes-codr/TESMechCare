import { createHash, randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { DbClient, Tx } from '../db/prisma.js';
import { withTenant } from '../db/transactions.js';
import { AppError } from '../errors/app-error.js';
import { redact } from '../redact.js';

// Idempotency-Key on POSTs (architecture 5, D-052; M1-5 c). The key row is inserted in the
// same transaction as the work, so the unique (tenant, membership, key) index decides:
// - a second identical request waits on the index while the first runs, then finds the
//   committed row and gets the stored response: the work runs once;
// - if the first fails, its row rolls back with its work and the second runs instead;
// - the same key with a different method, path or body is refused (IDEMPOTENCY_KEY_REUSED).
// Stored responses are redacted first, so no token or password is ever kept; a replay
// returns the redacted copy. Keys expire after 24 hours.

export const IDEMPOTENCY_TTL_HOURS = 24;
const KEY = /^[\x21-\x7e]{1,200}$/; // printable ASCII, no spaces, 1 to 200 characters

export interface IdempotentRequest {
  /** From the session (M1-6), never from input. */
  tenantId: string;
  membershipId: string;
  key: string;
  method: string;
  path: string;
  body: unknown;
}

export interface IdempotentResponse {
  status: number;
  body: unknown;
}

/** JSON with object keys sorted, so the same body always hashes the same. */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const entries = Object.entries(value)
    .filter(([, item]) => item !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, item]) => `${JSON.stringify(k)}:${canonicalJson(item)}`).join(',')}}`;
}

export function requestHash(request: Pick<IdempotentRequest, 'method' | 'path' | 'body'>): Buffer {
  return createHash('sha256')
    .update(
      canonicalJson({
        method: request.method.toUpperCase(),
        path: request.path,
        body: request.body,
      }),
    )
    .digest();
}

/** Validates the Idempotency-Key header value. */
export function parseIdempotencyKey(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  if (!KEY.test(header)) {
    throw new AppError(
      'IDEMPOTENCY_KEY_INVALID',
      'Idempotency-Key must be 1 to 200 printable characters without spaces',
    );
  }
  return header;
}

interface StoredRow {
  request_hash: Buffer;
  response_status: number | null;
  response_body: unknown;
}

@Injectable()
export class IdempotencyService {
  /**
   * Runs `work` once for this key, in a withTenant() transaction it shares with the key row.
   * `replayed` is true when the stored response of an earlier request is returned.
   */
  async run(
    app: DbClient,
    request: IdempotentRequest,
    work: (tx: Tx) => Promise<IdempotentResponse>,
  ): Promise<IdempotentResponse & { replayed: boolean }> {
    const key = parseIdempotencyKey(request.key) as string;
    const hash = requestHash(request);
    return withTenant(app, request.tenantId, async (tx) => {
      await tx.$executeRaw`
        DELETE FROM app.idempotency_keys
        WHERE tenant_id = ${request.tenantId}::uuid AND membership_id = ${request.membershipId}::uuid
          AND key = ${key} AND expires_at <= now()`;
      const id = randomUUID();
      const inserted = await tx.$executeRaw`
        INSERT INTO app.idempotency_keys (id, tenant_id, membership_id, key, request_hash, expires_at)
        VALUES (${id}::uuid, ${request.tenantId}::uuid, ${request.membershipId}::uuid, ${key},
                ${hash}, now() + make_interval(hours => ${IDEMPOTENCY_TTL_HOURS}::int))
        ON CONFLICT (tenant_id, membership_id, key) DO NOTHING`;

      if (inserted === 0) {
        const rows = await tx.$queryRaw<StoredRow[]>`
          SELECT request_hash, response_status, response_body FROM app.idempotency_keys
          WHERE tenant_id = ${request.tenantId}::uuid AND membership_id = ${request.membershipId}::uuid
            AND key = ${key}`;
        const stored = rows[0];
        if (!stored || stored.response_status === null) {
          throw new AppError('IDEMPOTENCY_IN_PROGRESS', 'A request with this key is still running');
        }
        if (!Buffer.from(stored.request_hash).equals(hash)) {
          throw new AppError(
            'IDEMPOTENCY_KEY_REUSED',
            'This Idempotency-Key was already used for a different request',
          );
        }
        return { status: stored.response_status, body: stored.response_body, replayed: true };
      }

      const response = await work(tx);
      await tx.$executeRaw`
        UPDATE app.idempotency_keys
        SET response_status = ${response.status}::int,
            response_body = ${JSON.stringify(redact(response.body) ?? null)}::jsonb
        WHERE id = ${id}::uuid`;
      return { ...response, replayed: false };
    });
  }
}

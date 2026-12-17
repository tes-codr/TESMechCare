import { randomUUID } from 'node:crypto';
import { insertAuthEmail } from '../db/inserts.js';
import type { Tx } from '../db/prisma.js';
import { normaliseEmail } from '../email.js';
import { type AuthEmailKeyring, payloadAad } from './keyring.js';
import { type AuthEmailKind, type AuthEmailPayload, isLinkKind } from './messages.js';

// Queues a sign-in email in the caller's transaction (D-049, D-069). The token exists only
// encrypted in the row; the caller stores its hash. After the transaction commits, the caller
// adds the returned ID to the auth-email queue (enqueueAuthEmail); if that is lost, the sweep
// finds the row within a minute.

export interface QueueAuthEmail {
  kind: AuthEmailKind;
  toEmail: string;
  /** Required for link emails (invitation, password_reset, email_change_confirm). */
  token?: string;
  tokenExpiresAt?: Date;
  data?: Record<string, string>;
}

export async function queueAuthEmail(
  tx: Tx,
  keyring: AuthEmailKeyring,
  email: QueueAuthEmail,
): Promise<string> {
  if (isLinkKind(email.kind) !== (email.tokenExpiresAt !== undefined)) {
    throw new Error('Link emails need tokenExpiresAt; notices must not have one');
  }
  if (isLinkKind(email.kind) && !email.token)
    throw new Error(`A ${email.kind} email needs a token`);
  const id = randomUUID();
  const toEmail = normaliseEmail(email.toEmail);
  const content: AuthEmailPayload = {
    ...(email.token !== undefined && { token: email.token }),
    ...(email.data !== undefined && { data: email.data }),
  };
  const payload =
    Object.keys(content).length === 0
      ? null
      : keyring.encrypt(
          Buffer.from(JSON.stringify(content), 'utf8'),
          payloadAad({ id, kind: email.kind, toEmail }),
        );
  await insertAuthEmail(tx, {
    id,
    kind: email.kind,
    toEmail,
    payload,
    tokenExpiresAt: email.tokenExpiresAt ?? null,
  });
  return id;
}

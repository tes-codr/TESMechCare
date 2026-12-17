import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { requireEnv } from '../env.js';

// Keyring for auth email payloads (D-069, design 3). AUTH_EMAIL_KEYS holds
// `<id>:<base64 32 bytes>[,<id>:<base64 32 bytes>…]`: the first key encrypts, every key can
// decrypt, so a key can be rotated without re-encrypting. AES-256-GCM through Node crypto.
// Stored format: version byte 0x01, 12-byte nonce, ciphertext, 16-byte tag. The additional
// authenticated data binds a payload to its row, so a payload moved to another row, or an
// address changed in the database, cannot be decrypted. Errors name the variable, never a key.

const VERSION = 0x01;
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_ID = /^[a-z0-9]{1,16}$/;

export class PayloadUnreadableError extends Error {
  constructor(reason: string) {
    super(`Auth email payload cannot be read: ${reason}`);
    this.name = 'PayloadUnreadableError';
  }
}

export interface EncryptedPayload {
  keyId: string;
  payload: Buffer;
}

export class AuthEmailKeyring {
  private constructor(
    private readonly keys: ReadonlyMap<string, Buffer>,
    readonly currentKeyId: string,
  ) {}

  static fromEnv(env: NodeJS.ProcessEnv = process.env): AuthEmailKeyring {
    return AuthEmailKeyring.parse(requireEnv('AUTH_EMAIL_KEYS', env));
  }

  static parse(value: string, name = 'AUTH_EMAIL_KEYS'): AuthEmailKeyring {
    const keys = new Map<string, Buffer>();
    const entries = value.split(',').map((entry) => entry.trim());
    for (const [index, entry] of entries.entries()) {
      const separator = entry.indexOf(':');
      const id = separator > 0 ? entry.slice(0, separator) : '';
      const encoded = separator > 0 ? entry.slice(separator + 1) : '';
      if (!KEY_ID.test(id)) {
        throw new Error(
          `${name} entry ${index + 1} needs an id of 1 to 16 lower-case letters or digits`,
        );
      }
      const key = Buffer.from(encoded, 'base64');
      if (key.length !== 32 || key.toString('base64') !== encoded) {
        throw new Error(`${name} key "${id}" must be exactly 32 bytes, base64-encoded`);
      }
      if (keys.has(id)) throw new Error(`${name} has key id "${id}" more than once`);
      keys.set(id, key);
    }
    const current = entries.length > 0 ? [...keys.keys()][0] : undefined;
    if (current === undefined) throw new Error(`${name} has no keys`);
    return new AuthEmailKeyring(keys, current);
  }

  encrypt(plaintext: Buffer, aad: string): EncryptedPayload {
    const key = this.keys.get(this.currentKeyId) as Buffer;
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
    cipher.setAAD(Buffer.from(aad, 'utf8'));
    const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
    return {
      keyId: this.currentKeyId,
      payload: Buffer.concat([Buffer.from([VERSION]), nonce, body, cipher.getAuthTag()]),
    };
  }

  decrypt(keyId: string, payload: Buffer, aad: string): Buffer {
    const key = this.keys.get(keyId);
    if (!key) throw new PayloadUnreadableError(`key "${keyId}" is not in the keyring`);
    if (payload.length < 1 + NONCE_BYTES + TAG_BYTES || payload[0] !== VERSION) {
      throw new PayloadUnreadableError('unknown format');
    }
    const nonce = payload.subarray(1, 1 + NONCE_BYTES);
    const tag = payload.subarray(payload.length - TAG_BYTES);
    const body = payload.subarray(1 + NONCE_BYTES, payload.length - TAG_BYTES);
    try {
      const decipher = createDecipheriv('aes-256-gcm', key, nonce, { authTagLength: TAG_BYTES });
      decipher.setAAD(Buffer.from(aad, 'utf8'));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(body), decipher.final()]);
    } catch {
      throw new PayloadUnreadableError('authentication failed');
    }
  }
}

/** Binds a payload to its row: ID, kind and address. */
export const payloadAad = (row: { id: string; kind: string; toEmail: string }): string =>
  `auth_email_outbox:${row.id}:${row.kind}:${row.toEmail}`;

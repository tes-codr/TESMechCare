import { createHash, randomBytes } from 'node:crypto';

// Session and device tokens: 256 random bits, sent only in cookies, stored only as SHA-256
// hashes (architecture 8.1). A database copy therefore holds no usable token.

export interface NewToken {
  token: string;
  hash: Buffer;
}

export function hashToken(token: string): Buffer {
  return createHash('sha256').update(token, 'utf8').digest();
}

export function newToken(): NewToken {
  const token = randomBytes(32).toString('base64url');
  return { token, hash: hashToken(token) };
}

/** A token as it must look; anything else is treated as no token, never looked up. */
export const TOKEN_FORMAT = /^[A-Za-z0-9_-]{43}$/;

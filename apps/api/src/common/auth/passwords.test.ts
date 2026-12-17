import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assertPasswordLength, hashPassword, verifyPassword } from './passwords.js';

// Architecture 8.1, 8.2: Argon2id hashes; passwords of 12 to 256 characters.

describe('passwords', () => {
  it('hashes with Argon2id and the stated parameters, and verifies', async () => {
    const password = randomBytes(18).toString('base64url');
    const stored = await hashPassword(password);
    expect(stored.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(stored.includes(password)).toBe(false);
    expect(await verifyPassword(stored, password)).toBe(true);
    expect(await verifyPassword(stored, `${password}x`)).toBe(false);
  });

  it('gives a different hash for the same password each time (random salt)', async () => {
    const password = randomBytes(18).toString('base64url');
    expect(await hashPassword(password)).not.toBe(await hashPassword(password));
  });

  it('treats a malformed stored hash as a failed check, not an error', async () => {
    expect(await verifyPassword('not-a-hash', 'whatever-password')).toBe(false);
  });

  it('allows 12 to 256 characters and names the setting, never the value, when refusing', () => {
    expect(() => assertPasswordLength('a'.repeat(12))).not.toThrow();
    expect(() => assertPasswordLength('a'.repeat(256))).not.toThrow();
    expect(() => assertPasswordLength('short-pass1', 'SEED_USER_PASSWORD')).toThrow(
      /^SEED_USER_PASSWORD must be 12 to 256 characters long$/,
    );
    expect(() => assertPasswordLength('a'.repeat(257))).toThrow(/12 to 256/);
  });
});

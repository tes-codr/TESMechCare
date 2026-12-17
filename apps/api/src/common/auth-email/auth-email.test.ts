import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { AuthEmailKeyring, PayloadUnreadableError, payloadAad } from './keyring.js';
import { composeAuthEmail } from './messages.js';
import { MAX_ATTEMPTS, retryDelaySeconds } from './processor.js';

// D-049, D-069: keyring, message texts and retry schedule.

const key = () => randomBytes(32).toString('base64');
const row = {
  id: '8f1d5b9e-0c2a-4c7e-9d4b-2f3a1b6c7d8e',
  kind: 'invitation',
  toEmail: 'a@example.test',
};

describe('AuthEmailKeyring (D-069)', () => {
  it('encrypts with the first key and decrypts with the row it belongs to', () => {
    const keyring = AuthEmailKeyring.parse(`k2:${key()},k1:${key()}`);
    const encrypted = keyring.encrypt(Buffer.from('{"token":"t"}'), payloadAad(row));
    expect(encrypted.keyId).toBe('k2');
    expect(encrypted.payload[0]).toBe(0x01);
    expect(encrypted.payload.includes(Buffer.from('"token"'))).toBe(false);
    expect(keyring.decrypt('k2', encrypted.payload, payloadAad(row)).toString()).toBe(
      '{"token":"t"}',
    );
  });

  it('refuses a payload moved to another row, kind or address', () => {
    const keyring = AuthEmailKeyring.parse(`k1:${key()}`);
    const { payload } = keyring.encrypt(Buffer.from('x'), payloadAad(row));
    for (const other of [
      { ...row, id: '00000000-0000-4000-8000-000000000001' },
      { ...row, kind: 'password_reset' },
      { ...row, toEmail: 'b@example.test' },
    ]) {
      expect(() => keyring.decrypt('k1', payload, payloadAad(other))).toThrow(
        PayloadUnreadableError,
      );
    }
  });

  it('refuses a tampered payload and an unknown key', () => {
    const keyring = AuthEmailKeyring.parse(`k1:${key()}`);
    const { payload } = keyring.encrypt(Buffer.from('secret-token'), payloadAad(row));
    const tampered = Buffer.from(payload);
    tampered[20] = (tampered[20] ?? 0) ^ 0xff;
    expect(() => keyring.decrypt('k1', tampered, payloadAad(row))).toThrow(/authentication failed/);
    expect(() => keyring.decrypt('k9', payload, payloadAad(row))).toThrow(/not in the keyring/);
  });

  it('after rotation, still decrypts rows written with the old key', () => {
    const k1 = key();
    const before = AuthEmailKeyring.parse(`k1:${k1}`);
    const old = before.encrypt(Buffer.from('old-row'), payloadAad(row));
    const after = AuthEmailKeyring.parse(`k2:${key()},k1:${k1}`);
    expect(after.currentKeyId).toBe('k2');
    expect(after.decrypt(old.keyId, old.payload, payloadAad(row)).toString()).toBe('old-row');
    // Once k1 is removed, its rows can no longer be read.
    const removed = AuthEmailKeyring.parse(`k2:${key()}`);
    expect(() => removed.decrypt('k1', old.payload, payloadAad(row))).toThrow(/not in the keyring/);
  });

  it.each([
    ['', /entry 1 needs an id/],
    ['nokey', /entry 1 needs an id/],
    ['K1:abc', /entry 1 needs an id/],
    ['k1:abc', /"k1" must be exactly 32 bytes/],
    [`k1:${randomBytes(16).toString('base64')}`, /exactly 32 bytes/],
    [`k1:${randomBytes(32).toString('base64url')}x`, /exactly 32 bytes/],
  ])('refuses a bad keyring %#, naming the variable and never a key', (value, message) => {
    let thrown: unknown;
    try {
      AuthEmailKeyring.parse(value);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    const text = (thrown as Error).message;
    expect(text).toMatch(message);
    expect(text.startsWith('AUTH_EMAIL_KEYS')).toBe(true);
    const material = value.split(':')[1] ?? '';
    expect(material.length > 4 && text.includes(material)).toBe(false);
  });

  it('refuses a repeated key id and a missing variable', () => {
    const k = key();
    expect(() => AuthEmailKeyring.parse(`k1:${k},k1:${key()}`)).toThrow(/"k1" more than once/);
    expect(() => AuthEmailKeyring.fromEnv({})).toThrow(
      /^Missing environment variable AUTH_EMAIL_KEYS$/,
    );
  });
});

describe('auth email messages (D-049)', () => {
  it('puts the token in the link fragment, never the path or query', () => {
    const email = composeAuthEmail(
      'password_reset',
      { token: 'abc+/=' },
      'https://app.example.test/',
    );
    expect(email.text).toContain('https://app.example.test/reset-password#token=abc%2B%2F%3D');
    expect(email.text).not.toMatch(/\?token=/);
  });

  it('names the tenant in an invitation when given', () => {
    const email = composeAuthEmail(
      'invitation',
      { token: 't', data: { tenantName: 'Acme' } },
      'http://x',
    );
    expect(email.subject).toBe('You are invited to Acme on MachineCare');
  });

  it('refuses a link email without a token; notices need none', () => {
    expect(() => composeAuthEmail('email_change_confirm', null, 'http://x')).toThrow(
      /needs a token/,
    );
    expect(composeAuthEmail('mfa_reset_notice', null, 'http://x').subject).toMatch(/reset/);
  });
});

describe('retry schedule (D-069)', () => {
  it('waits 30 seconds, doubling, at most 30 minutes, over 8 attempts', () => {
    expect(MAX_ATTEMPTS).toBe(8);
    expect([1, 2, 3, 4, 5, 6, 7, 8].map(retryDelaySeconds)).toEqual([
      30, 60, 120, 240, 480, 960, 1_800, 1_800,
    ]);
  });
});

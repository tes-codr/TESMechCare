import { describe, expect, it } from 'vitest';
import { REDACTED, isSecretKey, redact } from './redact.js';

describe('redact (M1-5)', () => {
  it.each([
    'password',
    'newPassword',
    'password_hash',
    'resetToken',
    'token_hash',
    'session-token',
    'X-Api-Key',
    'totp_secret_enc',
    'otp',
    'recoveryCodes',
    'Authorization',
    'set-cookie',
    'clientSecret',
    'privateKey',
    'credentials',
  ])('treats %s as secret', (key) => {
    expect(isSecretKey(key)).toBe(true);
  });

  it.each(['email', 'display_name', 'status', 'module_code', 'kind', 'id', 'tenantId'])(
    'keeps %s',
    (key) => {
      expect(isSecretKey(key)).toBe(false);
    },
  );

  it('replaces secrets at any depth and keeps everything else', () => {
    const input = {
      id: 'm-1',
      user: { email: 'a@example.test', password: 'p', sessions: [{ token: 't', label: 'x' }] },
      invitation: { token_hash: Buffer.from('h'), expires_at: new Date('2026-12-17T00:00:00Z') },
      count: 3n,
    };
    expect(redact(input)).toEqual({
      id: 'm-1',
      user: {
        email: 'a@example.test',
        password: REDACTED,
        sessions: [{ token: REDACTED, label: 'x' }],
      },
      invitation: { token_hash: REDACTED, expires_at: '2026-12-17T00:00:00.000Z' },
      count: '3',
    });
  });

  it('does not change its input', () => {
    const input = { password: 'p' };
    redact(input);
    expect(input).toEqual({ password: 'p' });
  });
});

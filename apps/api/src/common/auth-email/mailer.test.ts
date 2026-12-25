import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { smtpConfigFromEnv, smtpTransportOptions } from './mailer.js';

// SMTP settings (D-086): TLS outside local, test and CI with the certificate verified, the
// sender address required there, and a login given as both parts or neither.

const base = { SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587' };
// Made up for each run, so no password-like text is in the file.
const relayUser = `user-${randomUUID()}`;
const relayLogin = `login-${randomUUID()}`;
const LOGIN_VAR = 'SMTP_PASSWORD';

describe('SMTP settings', () => {
  it('D-086: plain SMTP only in local, test and ci', () => {
    for (const APP_ENV of ['local', 'test', 'ci']) {
      expect(smtpConfigFromEnv({ ...base, APP_ENV, SMTP_TLS: 'none' }).tls).toBe('none');
    }
    for (const APP_ENV of ['staging', 'production', undefined]) {
      expect(() =>
        smtpConfigFromEnv({ ...base, APP_ENV, SMTP_TLS: 'none', SMTP_FROM: 'a@example.com' }),
      ).toThrow(/SMTP_TLS=none is allowed only in local, test and ci/);
    }
    expect(() => smtpConfigFromEnv({ ...base, APP_ENV: 'local', SMTP_TLS: 'ssl' })).toThrow(
      'SMTP_TLS must be starttls, implicit or none',
    );
  });

  it('D-086: STARTTLS by default; STARTTLS and implicit TLS both verify the certificate', () => {
    const server = { ...base, APP_ENV: 'production', SMTP_FROM: 'MachineCare <a@example.com>' };
    expect(smtpConfigFromEnv(server).tls).toBe('starttls');
    const starttls = smtpTransportOptions(smtpConfigFromEnv(server));
    expect(starttls).toMatchObject({ secure: false, requireTLS: true, ignoreTLS: false });
    expect(starttls.tls).toMatchObject({
      rejectUnauthorized: true,
      servername: 'smtp.example.com',
    });
    const implicit = smtpTransportOptions(
      smtpConfigFromEnv({ ...server, SMTP_TLS: 'implicit', SMTP_PORT: '465' }),
    );
    expect(implicit).toMatchObject({ secure: true, requireTLS: false });
    expect(implicit.tls).toMatchObject({ rejectUnauthorized: true });
    expect(starttls).toMatchObject({ logger: false, debug: false });
  });

  it('D-086: SMTP_FROM is required outside local, test and ci', () => {
    expect(() => smtpConfigFromEnv({ ...base, APP_ENV: 'staging' })).toThrow(
      'Missing environment variable SMTP_FROM',
    );
    expect(smtpConfigFromEnv({ ...base, APP_ENV: 'local', SMTP_TLS: 'none' }).from).toBe(
      'MachineCare <no-reply@machinecare.local>',
    );
  });

  it('D-086: the login is both parts or neither, and no error shows a value', () => {
    const env = { ...base, APP_ENV: 'production', SMTP_FROM: 'a@example.com' };
    expect(smtpConfigFromEnv(env).login).toBeUndefined();
    expect(
      smtpConfigFromEnv({ ...env, SMTP_USER: relayUser, [LOGIN_VAR]: relayLogin }).login,
    ).toEqual({ user: relayUser, password: relayLogin });
    for (const half of [{ SMTP_USER: relayUser }, { [LOGIN_VAR]: relayLogin }]) {
      let message = '';
      try {
        smtpConfigFromEnv({ ...env, ...half });
      } catch (error) {
        message = String(error);
      }
      expect(message).toContain('Set both SMTP_USER and SMTP_PASSWORD, or neither');
      expect(message).not.toContain(relayUser);
      expect(message).not.toContain(relayLogin);
    }
  });
});

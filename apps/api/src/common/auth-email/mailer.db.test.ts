import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { smtpConfigFromEnv, smtpMailer, TemporaryEmailError, type SmtpOptions } from './mailer.js';

// SMTP login against the local Mailpit (D-086), which accepts only the login from .env
// (docker/mailpit/auth.txt, written by `pnpm setup:local`).

const MAILPIT_API = 'http://127.0.0.1:8025/api/v1';
const config = smtpConfigFromEnv();
const login = config.login;
const address = () => `smtp-${randomUUID()}@example.test`;

async function delivered(to: string): Promise<number> {
  const response = await fetch(`${MAILPIT_API}/search?query=${encodeURIComponent(`to:"${to}"`)}`);
  return ((await response.json()) as { messages: unknown[] }).messages.length;
}

async function failure(options: SmtpOptions, to: string): Promise<unknown> {
  try {
    await smtpMailer(options).send({ to, subject: 'Check', text: 'Check' });
  } catch (error) {
    return error;
  }
  throw new Error('the email was sent');
}

afterEach(() => vi.restoreAllMocks());

describe('SMTP login (D-086)', () => {
  it('D-086: the login from the settings delivers to Mailpit', async () => {
    expect(login).toBeDefined();
    const to = address();
    await smtpMailer(config).send({ to, subject: 'Login check', text: 'Sent with a login.' });
    expect(await delivered(to)).toBe(1);
  });

  it('D-086: without a login Mailpit refuses, so the login really is used', async () => {
    const withoutLogin: SmtpOptions = { ...config };
    delete withoutLogin.login;
    const to = address();
    const error = await failure(withoutLogin, to);
    expect(error).toBeInstanceOf(TemporaryEmailError);
    expect(await delivered(to)).toBe(0);
  });

  it('D-086: a wrong password fails for now, and neither the user name nor the password appears in the error or the logs', async () => {
    const user = login?.user ?? '';
    const wrong = `wrong-${randomUUID()}`;
    const lines: string[] = [];
    const record = (...parts: unknown[]) => {
      lines.push(parts.map(String).join(' '));
    };
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      vi.spyOn(console, method).mockImplementation(record);
    }
    const write = process.stdout.write.bind(process.stdout);
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk, ...rest) => {
      lines.push(String(chunk));
      return write(chunk, ...(rest as []));
    });
    vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      lines.push(String(chunk));
      return true;
    });

    const to = address();
    const error = await failure({ ...config, login: { user, password: wrong } }, to);
    vi.restoreAllMocks();

    expect(error).toBeInstanceOf(TemporaryEmailError);
    expect((error as TemporaryEmailError).reason).toBe('login');
    expect((error as Error).cause).toBeUndefined();
    const shown = [
      String(error),
      (error as Error).message,
      (error as Error).stack ?? '',
      JSON.stringify(error),
      ...lines,
    ].join('\n');
    expect(shown).not.toContain(user);
    expect(shown).not.toContain(wrong);
    expect(shown).not.toContain(login?.password ?? '');
    expect(await delivered(to)).toBe(0);
  });

  it('D-086: with STARTTLS required, a server without TLS is refused before the login is sent', async () => {
    const to = address();
    const error = await failure({ ...config, tls: 'starttls' }, to);
    expect(error).toBeInstanceOf(TemporaryEmailError);
    expect((error as TemporaryEmailError).reason).toBe('connection');
    expect(await delivered(to)).toBe(0);
  });
});

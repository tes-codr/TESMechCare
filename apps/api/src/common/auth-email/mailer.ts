import nodemailer from 'nodemailer';
import type SMTPTransport from 'nodemailer/lib/smtp-transport/index.js';
import { appEnv } from '../config/app-config.js';
import { requireEnv } from '../env.js';

// Sending one email. A Mailer reports a permanent rejection (the address or message will never
// be accepted) separately from a temporary failure (try again later). Error messages from the
// mail server can contain the address, so callers log only the error class and response code.
// The SMTP login never appears in a log line or an error: errors carry only a reason and a code.

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(email: OutgoingEmail): Promise<void>;
}

export class PermanentEmailError extends Error {
  constructor(readonly responseCode?: number) {
    super('The mail server permanently rejected the email');
    this.name = 'PermanentEmailError';
  }
}

export class TemporaryEmailError extends Error {
  constructor(
    readonly reason: 'timeout' | 'smtp_temporary' | 'connection' | 'login',
    readonly responseCode?: number,
  ) {
    super(`Sending failed for now (${reason})`);
    this.name = 'TemporaryEmailError';
  }
}

/**
 * `starttls`: plain connection upgraded with STARTTLS, which is required (usually port 587).
 * `implicit`: TLS from the first byte (usually port 465). `none`: no TLS, only in local, test
 * and CI (Mailpit). With TLS the server's certificate is always verified.
 */
export const SMTP_TLS_MODES = ['starttls', 'implicit', 'none'] as const;
export type SmtpTls = (typeof SMTP_TLS_MODES)[number];

export interface SmtpOptions {
  host: string;
  port: number;
  tls: SmtpTls;
  from: string;
  /** Both or neither (the relay may accept the server without a login). */
  login?: { user: string; password: string };
}

const LOCAL_FROM = 'MachineCare <no-reply@machinecare.local>';

/**
 * The SMTP settings: SMTP_HOST, SMTP_PORT, SMTP_TLS (default starttls), SMTP_FROM, and
 * SMTP_USER with SMTP_PASSWORD (on a server from the secrets files smtp_user and smtp_password,
 * read by deploy/app-entrypoint.sh). Outside local, test and CI: TLS is required and SMTP_FROM
 * must be set. A wrong or missing setting stops start-up with its name, never a value.
 */
export function smtpConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SmtpOptions {
  const where = appEnv(env);
  const relaxed = where === 'local' || where === 'test' || where === 'ci';
  const tls = (env['SMTP_TLS'] || 'starttls') as SmtpTls;
  if (!SMTP_TLS_MODES.includes(tls)) {
    throw new Error('SMTP_TLS must be starttls, implicit or none');
  }
  if (tls === 'none' && !relaxed) {
    throw new Error(`SMTP_TLS=none is allowed only in local, test and ci, not ${where}`);
  }
  const user = env['SMTP_USER'] ?? '';
  const password = env['SMTP_PASSWORD'] ?? '';
  if ((user === '') !== (password === '')) {
    throw new Error('Set both SMTP_USER and SMTP_PASSWORD, or neither');
  }
  const port = Number(requireEnv('SMTP_PORT', env));
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('SMTP_PORT must be a port number');
  }
  return {
    host: requireEnv('SMTP_HOST', env),
    port,
    tls,
    from: relaxed ? env['SMTP_FROM'] || LOCAL_FROM : requireEnv('SMTP_FROM', env),
    ...(user !== '' && { login: { user, password } }),
  };
}

/** Nodemailer's settings for these options; the certificate is never left unchecked. */
export function smtpTransportOptions(options: SmtpOptions): SMTPTransport.Options {
  return {
    host: options.host,
    port: options.port,
    secure: options.tls === 'implicit',
    requireTLS: options.tls === 'starttls',
    ignoreTLS: options.tls === 'none',
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2', servername: options.host },
    ...(options.login && { auth: { user: options.login.user, pass: options.login.password } }),
    // Nodemailer's own logging would print the SMTP conversation, login included.
    logger: false,
    debug: false,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  };
}

/** SMTP: Mailpit locally, the relay on a server (T8). */
export function smtpMailer(options: SmtpOptions): Mailer {
  const transport = nodemailer.createTransport(smtpTransportOptions(options));
  return {
    async send(email) {
      try {
        await transport.sendMail({
          from: options.from,
          to: email.to,
          subject: email.subject,
          text: email.text,
        });
      } catch (error) {
        // Only the code is kept, never the server's text or Nodemailer's error (which can
        // repeat the command sent): a fresh error without a cause.
        const code = (error as { responseCode?: unknown }).responseCode;
        const errorCode = (error as { code?: unknown }).code;
        // A refused login is the setup's fault, not the email's: retry once it is fixed.
        if (errorCode === 'EAUTH' || code === 530 || code === 534 || code === 535) {
          throw new TemporaryEmailError('login', typeof code === 'number' ? code : undefined);
        }
        // No TLS, a certificate that fails the check, or a broken connection: the setup or
        // the network, never the email (the server's code here answers STARTTLS, not the email).
        if (errorCode === 'ETLS' || errorCode === 'ESOCKET' || errorCode === 'ECONNECTION') {
          throw new TemporaryEmailError('connection');
        }
        if (typeof code === 'number' && code >= 500 && code < 600)
          throw new PermanentEmailError(code);
        throw new TemporaryEmailError(
          typeof code === 'number' ? 'smtp_temporary' : 'connection',
          typeof code === 'number' ? code : undefined,
        );
      }
    },
  };
}

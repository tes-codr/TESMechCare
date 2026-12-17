import nodemailer from 'nodemailer';

// Sending one email. A Mailer reports a permanent rejection (the address or message will never
// be accepted) separately from a temporary failure (try again later). Error messages from the
// mail server can contain the address, so callers log only the error class and response code.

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
    readonly reason: 'timeout' | 'smtp_temporary' | 'connection',
    readonly responseCode?: number,
  ) {
    super(`Sending failed for now (${reason})`);
    this.name = 'TemporaryEmailError';
  }
}

export interface SmtpOptions {
  host: string;
  port: number;
  from: string;
}

/** SMTP (Mailpit locally). Production SES comes with deployment and uses the same interface. */
export function smtpMailer(options: SmtpOptions): Mailer {
  const transport = nodemailer.createTransport({
    host: options.host,
    port: options.port,
    secure: false,
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 30_000,
  });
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
        const code = (error as { responseCode?: unknown }).responseCode;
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

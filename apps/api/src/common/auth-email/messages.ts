// Sign-in email texts (D-049). Links carry the token in the URL fragment, which browsers never
// send to a server, so it stays out of server and proxy logs and Referer headers. The screens
// that read it come with M1-8.

export const LINK_KINDS = ['invitation', 'password_reset', 'email_change_confirm'] as const;
export const NOTICE_KINDS = ['email_change_notice', 'mfa_reset_notice'] as const;
export type AuthEmailKind = (typeof LINK_KINDS)[number] | (typeof NOTICE_KINDS)[number];

/** What payload_enc holds, encrypted. */
export interface AuthEmailPayload {
  token?: string;
  /** Non-secret text for the message, such as the tenant name. */
  data?: Record<string, string>;
}

export interface ComposedEmail {
  subject: string;
  text: string;
}

const LINK_PATH: Record<(typeof LINK_KINDS)[number], string> = {
  invitation: '/accept-invitation',
  password_reset: '/reset-password',
  email_change_confirm: '/confirm-email',
};

export function isLinkKind(kind: string): kind is (typeof LINK_KINDS)[number] {
  return (LINK_KINDS as readonly string[]).includes(kind);
}

export function composeAuthEmail(
  kind: AuthEmailKind,
  payload: AuthEmailPayload | null,
  appUrl: string,
): ComposedEmail {
  if (isLinkKind(kind)) {
    if (!payload?.token) throw new Error(`A ${kind} email needs a token`);
    const link = `${appUrl.replace(/\/$/, '')}${LINK_PATH[kind]}#token=${encodeURIComponent(payload.token)}`;
    const tenant = payload.data?.['tenantName'];
    switch (kind) {
      case 'invitation':
        return {
          subject: tenant
            ? `You are invited to ${tenant} on MachineCare`
            : 'You are invited to MachineCare',
          text: `You have been invited to MachineCare${tenant ? ` by ${tenant}` : ''}.\n\nAccept the invitation: ${link}\n\nThe link works once. If you did not expect this email, ignore it.`,
        };
      case 'password_reset':
        return {
          subject: 'Reset your MachineCare password',
          text: `Someone asked to reset the password for this MachineCare account.\n\nChoose a new password: ${link}\n\nThe link works once and expires soon. If it was not you, ignore this email; your password stays the same.`,
        };
      case 'email_change_confirm':
        return {
          subject: 'Confirm your new MachineCare email address',
          text: `Confirm this address for your MachineCare account: ${link}\n\nThe link works once. Until you confirm, your old address stays in use.`,
        };
    }
  }
  switch (kind) {
    case 'email_change_notice':
      return {
        subject: 'Your MachineCare email address is being changed',
        text: 'A change of the email address for your MachineCare account was requested. If it was not you, contact your administrator at once.',
      };
    case 'mfa_reset_notice':
      return {
        subject: 'Your MachineCare two-step sign-in was reset',
        text: 'Two-step sign-in for your MachineCare account was reset, and all your sessions were ended. If you did not ask for this, contact your administrator at once.',
      };
  }
  throw new Error(`Unknown auth email kind ${String(kind)}`);
}

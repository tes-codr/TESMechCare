// Calls to the MachineCare API. The browser sends the session cookie itself (same origin, the
// API is proxied under /api), and adds the Origin header the API checks on every change.
// Every failure becomes an ApiError with the API's code, so screens can show plain words.

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: unknown,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function api<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/v1${path}`, {
      method,
      credentials: 'same-origin',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'NETWORK', 'Could not reach MachineCare.', null);
  }
  const text = await response.text();
  const parsed = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!response.ok) {
    throw new ApiError(
      response.status,
      typeof parsed['code'] === 'string' ? parsed['code'] : 'UNKNOWN',
      typeof parsed['message'] === 'string' ? parsed['message'] : 'Something went wrong.',
      parsed['details'] ?? null,
    );
  }
  return parsed as T;
}

/** Plain words for an error, with what to do next. */
export function describeError(error: unknown): string {
  if (!(error instanceof ApiError)) return 'Something went wrong. Try again.';
  switch (error.code) {
    case 'NETWORK':
      return 'Could not reach MachineCare. Check your connection and try again.';
    case 'INVALID_CREDENTIALS':
      return error.message.includes('email')
        ? 'The email address or password is not correct. Check both and try again.'
        : 'The password is not correct. Try again.';
    case 'RATE_LIMITED': {
      const seconds = (error.details as { retryAfterSeconds?: number } | null)?.retryAfterSeconds;
      const minutes = seconds ? Math.max(1, Math.ceil(seconds / 60)) : undefined;
      return minutes
        ? `Too many attempts. Wait ${minutes} minute${minutes === 1 ? '' : 's'} and try again.`
        : 'Too many attempts. Wait a few minutes and try again.';
    }
    case 'MFA_REQUIRED':
      return 'This account needs two-step sign-in, which is not available yet. Contact TES support.';
    case 'LINK_INVALID':
      return 'This link has expired or was already used. Ask for a new one.';
    case 'SIGN_IN_REQUIRED':
      return 'Sign in with the invited email address to accept this invitation.';
    case 'INVITATION_FOR_OTHER_ACCOUNT':
      return 'This invitation is for a different email address. Sign out, then sign in with that address.';
    case 'EMAIL_IN_USE_IN_TENANT':
      return 'This email is already used in your company.';
    case 'VERSION_CONFLICT':
      return 'Someone else saved changes here while you were editing. Reload to see them, then make your change again.';
    case 'VALIDATION_FAILED':
      // File checks name the problem in plain words; form checks point to the fields.
      return Array.isArray(error.details) &&
        (error.details as { path?: string }[]).some(
          (d) => d.path === 'file' || d.path === 'size' || d.path === 'filename',
        )
        ? error.message
        : 'Some values are not allowed. Check the highlighted fields.';
    case 'MODULE_NOT_ENTITLED':
      return 'Your organisation does not have this module turned on. Contact TES to turn it on.';
    case 'PERMISSION_DENIED':
      return 'You do not have permission to do this.';
    case 'NOT_FOUND':
      return 'This item was not found. It may have been removed.';
    case 'TENANT_NOT_CHOSEN':
      return 'Choose an organisation first. If it is no longer listed, it may have been suspended.';
    case 'UPLOAD_FAILED':
      return 'The file could not be stored. Try again.';
    case 'CONFLICT':
      // Conflict messages from the API are written for people and name what to do.
      return error.message;
    case 'UNAUTHENTICATED':
      return 'Your session has ended. Sign in again.';
    case 'ORIGIN_NOT_ALLOWED':
      return 'This page could not send the request. Reload the page and try again.';
    default:
      return 'Something went wrong. Try again.';
  }
}

export interface Me {
  user: { id: string; name: string; email: string };
  session: {
    kind: 'tenant' | 'platform' | 'choose_tenant' | 'no_tenant';
    tenant: { id: string; name: string } | null;
    membershipId: string | null;
  };
  memberships: {
    membershipId: string;
    tenantId: string;
    tenantName: string;
    kind: 'staff' | 'distributor';
    displayName: string;
    roles: string[];
  }[];
  permissions: string[];
  modules: string[];
}

export type SignInNext = 'home' | 'choose_tenant' | 'no_tenant' | 'platform';

export interface SessionInfo {
  id: string;
  createdAt: string;
  lastSeenAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

// One error format for every API response (architecture 2.1): `code`, `message`, `details`,
// `requestId`. Services throw AppError with a code from this list; the HTTP status follows
// from the code. A missing module entitlement has its own code (BRD 7.3).

export const ERROR_STATUS = {
  VALIDATION_FAILED: 400,
  LINK_INVALID: 400,
  IDEMPOTENCY_KEY_INVALID: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  SIGN_IN_REQUIRED: 401,
  PERMISSION_DENIED: 403,
  ORIGIN_NOT_ALLOWED: 403,
  MFA_REQUIRED: 403,
  TENANT_NOT_CHOSEN: 403,
  REAUTHENTICATION_REQUIRED: 403,
  MODULE_NOT_ENTITLED: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  INVITATION_FOR_OTHER_ACCOUNT: 409,
  EMAIL_IN_USE_IN_TENANT: 409,
  VERSION_CONFLICT: 409,
  IDEMPOTENCY_IN_PROGRESS: 409,
  IDEMPOTENCY_KEY_REUSED: 422,
  RATE_LIMITED: 429,
  INTERNAL_ERROR: 500,
} as const;

export type ErrorCode = keyof typeof ERROR_STATUS;

export interface ErrorBody {
  code: ErrorCode;
  message: string;
  details: unknown;
  requestId: string;
}

export class AppError extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details: unknown = null,
  ) {
    super(message);
    this.name = 'AppError';
    this.status = ERROR_STATUS[code];
  }
}

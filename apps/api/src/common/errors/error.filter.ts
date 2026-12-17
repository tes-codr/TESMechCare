import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import { ZodError } from 'zod';
import { AppError, ERROR_STATUS, type ErrorBody, type ErrorCode } from './app-error.js';
import { type RequestWithId } from './request-id.js';

// Turns every thrown error into the one error format. Only AppError and Zod messages reach
// the client; anything unexpected becomes INTERNAL_ERROR with a fixed message, and is logged
// with its request ID so it can be found.

const CODE_BY_STATUS: Record<number, ErrorCode> = {
  400: 'VALIDATION_FAILED',
  401: 'UNAUTHENTICATED',
  403: 'PERMISSION_DENIED',
  404: 'NOT_FOUND',
  409: 'CONFLICT',
  429: 'RATE_LIMITED',
};

const MESSAGE: Record<ErrorCode, string> = {
  VALIDATION_FAILED: 'The request is not valid',
  LINK_INVALID: 'This link has expired or was already used. Ask for a new one.',
  IDEMPOTENCY_KEY_INVALID: 'The Idempotency-Key header is not valid',
  UNAUTHENTICATED: 'Sign in to continue',
  INVALID_CREDENTIALS: 'The email address or password is not correct',
  SIGN_IN_REQUIRED: 'Sign in with the invited email address to accept this invitation',
  PERMISSION_DENIED: 'Permission denied',
  ORIGIN_NOT_ALLOWED: 'This request did not come from the MachineCare app',
  MFA_REQUIRED: 'Two-step sign-in is required for this account',
  TENANT_NOT_CHOSEN: 'Choose an organisation first',
  REAUTHENTICATION_REQUIRED: 'Enter your password again to continue',
  MODULE_NOT_ENTITLED: 'This module is not active for your organisation',
  NOT_FOUND: 'Not found',
  CONFLICT: 'The request conflicts with the current state',
  INVITATION_FOR_OTHER_ACCOUNT: 'This invitation is for a different email address',
  EMAIL_IN_USE_IN_TENANT: 'This email is already used in your company',
  VERSION_CONFLICT: 'The record was changed by someone else; reload and try again',
  IDEMPOTENCY_IN_PROGRESS: 'A request with this Idempotency-Key is still running',
  IDEMPOTENCY_KEY_REUSED: 'This Idempotency-Key was already used for a different request',
  RATE_LIMITED: 'Too many requests; try again later',
  INTERNAL_ERROR: 'Something went wrong',
};

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_STATUS, value);
}

export function toErrorBody(
  exception: unknown,
  requestId: string,
): { status: number; body: ErrorBody } {
  if (exception instanceof AppError) {
    return {
      status: exception.status,
      body: {
        code: exception.code,
        message: exception.message,
        details: exception.details,
        requestId,
      },
    };
  }
  if (exception instanceof ZodError) {
    const details = exception.issues.map((issue) => ({
      path: issue.path.map(String).join('.'),
      message: issue.message,
    }));
    return {
      status: 400,
      body: { code: 'VALIDATION_FAILED', message: MESSAGE.VALIDATION_FAILED, details, requestId },
    };
  }
  if (exception instanceof HttpException) {
    // A Nest exception may carry one of our codes (for example PermissionGuard's); its own
    // text is replaced by the standard message for that code.
    const status = exception.getStatus();
    const response = exception.getResponse();
    const given =
      typeof response === 'object' && response !== null
        ? (response as { code?: unknown }).code
        : undefined;
    const code = isErrorCode(given)
      ? given
      : (CODE_BY_STATUS[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'CONFLICT'));
    return {
      status: isErrorCode(given) ? ERROR_STATUS[given] : status,
      body: { code, message: MESSAGE[code], details: null, requestId },
    };
  }
  return {
    status: 500,
    body: { code: 'INTERNAL_ERROR', message: MESSAGE.INTERNAL_ERROR, details: null, requestId },
  };
}

interface JsonResponse {
  status(code: number): JsonResponse;
  json(body: unknown): void;
}

@Catch()
export class ErrorFilter implements ExceptionFilter {
  private readonly logger = new Logger('ErrorFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const requestId = http.getRequest<RequestWithId>().requestId ?? 'unknown';
    const { status, body } = toErrorBody(exception, requestId);
    if (status >= 500) {
      const error = exception instanceof Error ? exception : new Error(String(exception));
      this.logger.error(`${error.name} [requestId=${requestId}]`, error.stack);
    }
    http.getResponse<JsonResponse>().status(status).json(body);
  }
}

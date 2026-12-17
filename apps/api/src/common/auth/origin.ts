import { toErrorBody } from '../errors/error.filter.js';
import { AppError } from '../errors/app-error.js';
import type { RequestWithId } from '../errors/request-id.js';

// Every state-changing request, sign-in included, must carry an Origin header equal to the web
// app's origin (rule 3, architecture 8.1). Browsers always send Origin on such requests, so a
// missing or different one means another site or a script. GET and HEAD change nothing.

const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

interface OriginRequest extends RequestWithId {
  method: string;
  headers: Record<string, string | string[] | undefined>;
}

interface JsonResponse {
  status(code: number): JsonResponse;
  json(body: unknown): void;
}

export function originMiddleware(allowedOrigin: string) {
  return (request: OriginRequest, response: JsonResponse, next: () => void): void => {
    if (SAFE.has(request.method.toUpperCase()) || request.headers['origin'] === allowedOrigin) {
      next();
      return;
    }
    const { status, body } = toErrorBody(
      new AppError('ORIGIN_NOT_ALLOWED', 'This request did not come from the MachineCare app'),
      request.requestId ?? 'unknown',
    );
    response.status(status).json(body);
  };
}

import { randomUUID } from 'node:crypto';

// Every request gets its own ID, returned in the X-Request-Id header and in every error body,
// and used in logs and audit entries. A client-supplied ID is never trusted.

export interface RequestWithId {
  requestId?: string;
}

interface HeaderResponse {
  setHeader(name: string, value: string): void;
}

export function requestIdMiddleware(
  request: RequestWithId,
  response: HeaderResponse,
  next: () => void,
): void {
  request.requestId = randomUUID();
  response.setHeader('X-Request-Id', request.requestId);
  next();
}

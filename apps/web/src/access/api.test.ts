import { describe, expect, it } from 'vitest';
import { ApiError, describeError } from './api';

// Plain words for every error the access screens can meet (M1-6).

describe('describeError', () => {
  const error = (code: string, message = '', details: unknown = null) =>
    new ApiError(400, code, message, details);

  it('gives one message for a wrong email or password, whichever it was', () => {
    expect(
      describeError(error('INVALID_CREDENTIALS', 'The email address or password is not correct')),
    ).toBe('The email address or password is not correct. Check both and try again.');
  });

  it('says how long to wait when locked', () => {
    expect(describeError(error('RATE_LIMITED', '', { retryAfterSeconds: 300 }))).toBe(
      'Too many attempts. Wait 5 minutes and try again.',
    );
    expect(describeError(error('RATE_LIMITED', '', { retryAfterSeconds: 20 }))).toBe(
      'Too many attempts. Wait 1 minute and try again.',
    );
  });

  it('explains network, MFA and unknown errors with what to do next', () => {
    expect(describeError(error('NETWORK'))).toMatch(/Check your connection/);
    expect(describeError(error('MFA_REQUIRED'))).toMatch(/two-step sign-in/);
    expect(describeError(new Error('x'))).toBe('Something went wrong. Try again.');
  });
});

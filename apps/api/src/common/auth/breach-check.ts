import { createHash } from 'node:crypto';

// Breached-password check (architecture 8.2, rule 8): only the first 5 characters of the
// password's SHA-1 hash leave the server (k-anonymity range API, with padding); the match is
// made locally. It runs outside any database transaction with a short timeout. If the service
// is slow or down, the password is allowed and the caller logs the event.

export type BreachResult = 'breached' | 'not_found' | 'unavailable';

export interface BreachCheckOptions {
  /** PWNED_PASSWORDS_URL, ending in "/range/". */
  url: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
}

export async function checkBreachedPassword(
  password: string,
  options: BreachCheckOptions,
): Promise<BreachResult> {
  const sha1 = createHash('sha1').update(password, 'utf8').digest('hex').toUpperCase();
  const prefix = sha1.slice(0, 5);
  const suffix = sha1.slice(5);
  try {
    const response = await (options.fetch ?? fetch)(`${options.url}${prefix}`, {
      headers: { 'Add-Padding': 'true' },
      signal: AbortSignal.timeout(options.timeoutMs ?? 3_000),
    });
    if (!response.ok) return 'unavailable';
    const body = await response.text();
    for (const line of body.split('\n')) {
      const [candidate, count] = line.trim().split(':');
      if (candidate === suffix && Number(count) > 0) return 'breached';
    }
    return 'not_found';
  } catch {
    return 'unavailable';
  }
}

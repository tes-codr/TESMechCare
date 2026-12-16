/**
 * The one email normaliser (D-064). Every email is passed through it before it is saved or
 * looked up, so what a person types never changes which account they reach. The database
 * enforces the lower-case part with CHECK constraints on users.email and
 * email_change_requests.new_email; trimming happens only here.
 */
export function normaliseEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

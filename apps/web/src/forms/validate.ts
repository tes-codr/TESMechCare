// Form checks with the same Zod schemas the API uses (@machinecare/shared, M2-1): the screen
// shows field errors before sending, and the API checks the same rules again.

interface Issue {
  path: readonly PropertyKey[];
  message: string;
}

/** Any shared schema: only safeParse is needed, so the web app does not depend on zod itself. */
export interface Schema<T> {
  safeParse(
    value: unknown,
  ): { success: true; data: T } | { success: false; error: { issues: Issue[] } };
}

export type Checked<T> = { ok: true; data: T } | { ok: false; errors: Record<string, string> };

/** Field errors keyed by the dotted path of each issue; the first message per field wins. */
export function check<T>(schema: Schema<T>, value: unknown): Checked<T> {
  const result = schema.safeParse(value);
  if (result.success) return { ok: true, data: result.data };
  const errors: Record<string, string> = {};
  for (const issue of result.error.issues) {
    const path = issue.path.map(String).join('.');
    errors[path] ??= issue.message;
  }
  return { ok: false, errors };
}

// Recognises PostgreSQL errors that reach the app through Prisma and its pg adapter, whose
// shape differs between raw and typed queries: the SQLSTATE and constraint name appear in the
// message or the error's metadata. Used to turn a unique violation into a business error.

function describe(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  let text = `${error.message} ${String((error as { code?: unknown }).code ?? '')}`;
  try {
    text += ` ${JSON.stringify(error)}`;
  } catch {
    // circular metadata: the message is enough
  }
  const cause = (error as { cause?: unknown }).cause;
  return cause ? `${text} ${describe(cause)}` : text;
}

/** True for a unique violation (23505), on the named constraint when one is given. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const text = describe(error);
  const unique = text.includes('23505') || /unique constraint|duplicate key/i.test(text);
  return unique && (constraint === undefined || text.includes(constraint));
}

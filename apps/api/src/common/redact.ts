// Removes secrets from data that is stored for later reading: audit before/after values and
// stored idempotent responses (M1-5). A value is replaced when its key names a password,
// token, secret, key material, hash or cookie, at any depth. Keys are compared without case,
// "_" or "-", so `password_hash`, `resetToken` and `X-Api-Key` are all caught.

export const REDACTED = '[REDACTED]';

const SECRET_KEY_PARTS = [
  'password',
  'passwd',
  'secret',
  'token',
  'totp',
  'otp',
  'recoverycode',
  'hash',
  'apikey',
  'privatekey',
  'encryptionkey',
  'authorization',
  'cookie',
  'credential',
];

export function isSecretKey(key: string): boolean {
  const normalised = key.toLowerCase().replace(/[_-]/g, '');
  return SECRET_KEY_PARTS.some((part) => normalised.includes(part));
}

const MAX_DEPTH = 32;

/** A JSON-safe copy of `value` with every secret-named field replaced by REDACTED. */
export function redact(value: unknown, depth = 0): unknown {
  if (depth > MAX_DEPTH) throw new Error('redact: value is nested too deeply');
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? value.toString() : value;
  }
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map((item) => redact(item, depth + 1));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      key,
      isSecretKey(key) ? REDACTED : redact(item, depth + 1),
    ]),
  );
}

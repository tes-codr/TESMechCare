import { hash, verify } from '@node-rs/argon2';

// Password hashing (architecture 8.1, 8.2): Argon2id with explicit cost parameters (OWASP's
// recommended 19 MiB, 2 passes, 1 lane), so a library default change never weakens stored
// hashes. Argon2id is the library's default algorithm (its Algorithm enum is a const enum,
// which isolatedModules cannot use); passwords.test.ts fails if a hash is not `$argon2id$`.
// Passwords are 12 to 256 characters; no complexity rules (D-037).

export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

const OPTIONS = {
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

/** Throws when the length is outside the allowed range; never includes the password. */
export function assertPasswordLength(password: string, name = 'Password'): void {
  const length = [...password].length;
  if (length < PASSWORD_MIN_LENGTH || length > PASSWORD_MAX_LENGTH) {
    throw new Error(
      `${name} must be ${PASSWORD_MIN_LENGTH} to ${PASSWORD_MAX_LENGTH} characters long`,
    );
  }
}

/** An Argon2id hash in PHC string format (`$argon2id$v=19$m=19456,t=2,p=1$…`). */
export async function hashPassword(password: string): Promise<string> {
  assertPasswordLength(password);
  return hash(password, OPTIONS);
}

export async function verifyPassword(storedHash: string, password: string): Promise<boolean> {
  try {
    return await verify(storedHash, password);
  } catch {
    return false;
  }
}

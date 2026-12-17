import { randomBytes } from 'node:crypto';
import { ConcurrencyGate } from './concurrency-gate.js';
import { hashPassword, verifyPassword } from './passwords.js';

// Every password check goes through here (rule 1, M1-6). When there is no stored hash (an
// unknown email, or a user without a password), the password is checked against a dummy hash
// made at start-up, so every outcome costs one Argon2 check and the timing does not show
// whether an account exists. All checks share one concurrency gate.

export class PasswordVerifier {
  private dummyHash: Promise<string> | undefined;
  /** Argon2 checks run so far; tests use it to prove the dummy check ran. */
  checks = 0;

  constructor(readonly gate: ConcurrencyGate = new ConcurrencyGate(4, 100)) {}

  /** True only for a real stored hash that matches. */
  async verify(storedHash: string | null, password: string): Promise<boolean> {
    const hash = storedHash ?? (await this.dummy());
    const matches = await this.gate.run(() => {
      this.checks += 1;
      return verifyPassword(hash, password);
    });
    return storedHash !== null && matches;
  }

  async hash(password: string): Promise<string> {
    return this.gate.run(() => hashPassword(password));
  }

  private dummy(): Promise<string> {
    this.dummyHash ??= hashPassword(randomBytes(24).toString('base64url'));
    return this.dummyHash;
  }
}

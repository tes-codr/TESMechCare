import { AppError } from '../errors/app-error.js';

// Limits how many Argon2 checks run at once in this process (rule 1, M1-6). Each check uses
// about 19 MiB and real CPU time, so a burst of sign-ins could otherwise exhaust the server.
// Extra checks wait in line; when the line is full, the request is refused as rate limited.

export class ConcurrencyGate {
  private running = 0;
  private readonly waiting: (() => void)[] = [];

  constructor(
    readonly maxRunning: number,
    readonly maxWaiting: number,
  ) {}

  get active(): number {
    return this.running;
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.running >= this.maxRunning) {
      if (this.waiting.length >= this.maxWaiting) {
        throw new AppError(
          'RATE_LIMITED',
          'Too many sign-ins are being checked; try again shortly',
        );
      }
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.running += 1;
    }
    try {
      return await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running -= 1;
    }
  }
}

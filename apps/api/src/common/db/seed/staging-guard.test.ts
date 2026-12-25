import { describe, expect, it } from 'vitest';
import { assertStagingOnly } from './staging-guard.js';

// M2-13 (T5, D-071 4): the demo command refuses to run anywhere but staging, and never takes a
// file, so real data can never go through it.

describe('staging demo command guard (M2-13, T5)', () => {
  it('runs only where APP_ENV is staging', () => {
    for (const appEnv of [undefined, 'production', 'local', 'test', 'ci', 'Staging']) {
      expect(() => assertStagingOnly({ APP_ENV: appEnv }, [])).toThrow(/runs only on staging/);
    }
    expect(() => assertStagingOnly({ APP_ENV: 'staging' }, [])).not.toThrow();
  });

  it('takes no arguments, so it cannot read a file of real data', () => {
    expect(() => assertStagingOnly({ APP_ENV: 'staging' }, ['pilot.csv'])).toThrow(
      /takes no arguments or files/,
    );
  });
});

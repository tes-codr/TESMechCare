import { describe, expect, it } from 'vitest';
import { normaliseSerial } from './serial.js';

describe('normaliseSerial (OD-15)', () => {
  it('trims, upper-cases and removes spaces', () => {
    expect(normaliseSerial('  ab 12-c 3 ')).toBe('AB12-C3');
  });

  it('returns null for a blank serial', () => {
    expect(normaliseSerial('   ')).toBeNull();
  });
});

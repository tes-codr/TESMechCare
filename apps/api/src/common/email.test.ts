import { describe, expect, it } from 'vitest';
import { normaliseEmail } from './email.js';

describe('normaliseEmail (D-064)', () => {
  it('trims and lower-cases', () => {
    expect(normaliseEmail('  Asha.K@Example.TEST \t')).toBe('asha.k@example.test');
  });

  it('gives the same result for any case typed', () => {
    const forms = ['ASHA@EXAMPLE.TEST', 'asha@example.test', ' Asha@Example.Test '];
    expect(new Set(forms.map(normaliseEmail))).toEqual(new Set(['asha@example.test']));
  });
});

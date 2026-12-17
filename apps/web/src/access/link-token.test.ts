import { describe, expect, it } from 'vitest';
import { tokenFromHash } from './link-token';
import { checkNewPassword } from './NewPasswordFields';

// M1-8: tokens come from the URL fragment only; new-password checks match the API's.

describe('tokenFromHash', () => {
  it('reads the token from the fragment', () => {
    expect(tokenFromHash('#token=abc_DEF-123')).toBe('abc_DEF-123');
    expect(tokenFromHash('#x=1&token=abc%2Bdef')).toBe('abc+def');
  });

  it('finds nothing without a token, and survives a malformed one', () => {
    expect(tokenFromHash('')).toBeUndefined();
    expect(tokenFromHash('#other=1')).toBeUndefined();
    expect(tokenFromHash('#token=%E0%A4%A')).toBeUndefined();
  });
});

describe('checkNewPassword', () => {
  it('asks for 12 to 256 characters and the same password twice, with no symbol rules', () => {
    expect(checkNewPassword('three random words', 'three random words')).toEqual({});
    expect(checkNewPassword('short', 'short')).toEqual({ password: 'Use at least 12 characters' });
    expect(checkNewPassword('a'.repeat(257), 'a'.repeat(257))).toEqual({
      password: 'Use at most 256 characters',
    });
    expect(checkNewPassword('three random words', 'different words')).toEqual({
      repeat: 'The two passwords are not the same',
    });
  });
});

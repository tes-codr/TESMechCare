import { PasswordField } from '../components';

// The two "new password" fields used by reset and invitation screens, with the hint
// (D-071: at least 12 characters, no symbol rules).

export const PASSWORD_HINT = 'At least 12 characters. Use three or four random words.';

export interface NewPasswordErrors {
  password?: string;
  repeat?: string;
}

export function checkNewPassword(password: string, repeat: string): NewPasswordErrors {
  const length = [...password].length;
  return {
    ...(length < 12 && { password: 'Use at least 12 characters' }),
    ...(length > 256 && { password: 'Use at most 256 characters' }),
    ...(repeat !== password && { repeat: 'The two passwords are not the same' }),
  };
}

export function NewPasswordFields({
  password,
  repeat,
  onPassword,
  onRepeat,
  errors,
}: {
  password: string;
  repeat: string;
  onPassword: (value: string) => void;
  onRepeat: (value: string) => void;
  errors: NewPasswordErrors;
}) {
  return (
    <>
      <PasswordField
        label="New password"
        name="newPassword"
        autoComplete="new-password"
        description={PASSWORD_HINT}
        value={password}
        onChange={onPassword}
        required
        {...(errors.password !== undefined && { error: errors.password })}
      />
      <PasswordField
        label="New password again"
        name="repeatPassword"
        autoComplete="new-password"
        value={repeat}
        onChange={onRepeat}
        required
        {...(errors.repeat !== undefined && { error: errors.repeat })}
      />
    </>
  );
}

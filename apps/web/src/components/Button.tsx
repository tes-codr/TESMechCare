import { Button as MantineButton } from '@mantine/core';
import type { ReactNode } from 'react';

// Buttons (D-087): primary (the one main action of a view), secondary (everything else),
// danger (removes or ends something) and quiet (low-emphasis actions in lists and toolbars).

export type ButtonVariant = 'primary' | 'secondary' | 'danger' | 'quiet';

export interface ButtonProps {
  children: ReactNode;
  variant?: ButtonVariant;
  /** Defaults to "button", so a button inside a form never submits it by accident. */
  type?: 'button' | 'submit';
  /** Shows a spinner and blocks further clicks while an action runs. */
  loading?: boolean;
  disabled?: boolean;
  fullWidth?: boolean;
  onClick?: () => void;
}

const STYLE: Record<ButtonVariant, { variant: string; color?: string }> = {
  primary: { variant: 'filled' },
  secondary: { variant: 'default' },
  danger: { variant: 'filled', color: 'var(--mc-danger)' },
  quiet: { variant: 'subtle' },
};

export function Button({
  children,
  variant = 'primary',
  type = 'button',
  loading = false,
  disabled = false,
  fullWidth = false,
  onClick,
}: ButtonProps) {
  const style = STYLE[variant];
  return (
    <MantineButton
      type={type}
      variant={style.variant}
      className="mc-button"
      data-mc-variant={variant}
      {...(style.color !== undefined && { color: style.color })}
      loading={loading}
      disabled={disabled || loading}
      fullWidth={fullWidth}
      {...(onClick !== undefined && { onClick })}
    >
      {children}
    </MantineButton>
  );
}

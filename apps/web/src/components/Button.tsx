import { Button as MantineButton } from '@mantine/core';
import type { ReactNode } from 'react';

export type ButtonVariant = 'primary' | 'secondary' | 'danger';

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
  danger: { variant: 'filled', color: 'red' },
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

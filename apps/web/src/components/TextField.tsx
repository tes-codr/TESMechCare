import { PasswordInput, TextInput } from '@mantine/core';
import type { ChangeEvent } from 'react';

// Form fields with a visible label, an optional hint and an error message linked to the
// input, so screen readers announce them (BRD 22.8). Password fields allow pasting and
// password managers (architecture 8.2).

interface FieldProps {
  label: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  description?: string;
  error?: string;
  required?: boolean;
  disabled?: boolean;
}

export interface TextFieldProps extends FieldProps {
  type?: 'text' | 'email' | 'tel' | 'search' | 'date' | 'datetime-local';
  autoComplete?: string;
  placeholder?: string;
}

const fieldProps = (props: FieldProps) => ({
  label: props.label,
  name: props.name,
  value: props.value,
  onChange: (event: ChangeEvent<HTMLInputElement>) => props.onChange(event.currentTarget.value),
  required: props.required ?? false,
  disabled: props.disabled ?? false,
  ...(props.description !== undefined && { description: props.description }),
  ...(props.error !== undefined && { error: props.error }),
});

export function TextField(props: TextFieldProps) {
  return (
    <TextInput
      {...fieldProps(props)}
      type={props.type ?? 'text'}
      {...(props.autoComplete !== undefined && { autoComplete: props.autoComplete })}
      {...(props.placeholder !== undefined && { placeholder: props.placeholder })}
    />
  );
}

export interface PasswordFieldProps extends FieldProps {
  /** "current-password" to sign in; "new-password" when setting one. */
  autoComplete?: 'current-password' | 'new-password';
}

export function PasswordField(props: PasswordFieldProps) {
  return (
    <PasswordInput {...fieldProps(props)} autoComplete={props.autoComplete ?? 'current-password'} />
  );
}

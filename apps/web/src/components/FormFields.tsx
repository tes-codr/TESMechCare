import { Checkbox, NativeSelect, TextInput, Textarea } from '@mantine/core';
import type { ChangeEvent } from 'react';

// More form fields, with the same rules as TextField: a visible label, an optional hint and an
// error linked to the input. Selects are native, so phones show their own picker.

interface BaseProps {
  label: string;
  name: string;
  description?: string;
  error?: string;
  required?: boolean;
  disabled?: boolean;
}

const base = (props: BaseProps) => ({
  label: props.label,
  name: props.name,
  required: props.required ?? false,
  disabled: props.disabled ?? false,
  ...(props.description !== undefined && { description: props.description }),
  ...(props.error !== undefined && { error: props.error }),
});

export interface NumberFieldProps extends BaseProps {
  /** Kept as text while typing; the screen converts it when saving. */
  value: string;
  onChange: (value: string) => void;
  min?: number;
  max?: number;
}

export function NumberField(props: NumberFieldProps) {
  return (
    <TextInput
      {...base(props)}
      type="number"
      inputMode="numeric"
      value={props.value}
      onChange={(event: ChangeEvent<HTMLInputElement>) => props.onChange(event.currentTarget.value)}
      {...(props.min !== undefined && { min: props.min })}
      {...(props.max !== undefined && { max: props.max })}
    />
  );
}

export interface SelectFieldProps extends BaseProps {
  value: string;
  onChange: (value: string) => void;
  options: readonly { value: string; label: string }[];
}

export function SelectField(props: SelectFieldProps) {
  return (
    <NativeSelect
      {...base(props)}
      value={props.value}
      data={props.options.map((o) => ({ value: o.value, label: o.label }))}
      onChange={(event: ChangeEvent<HTMLSelectElement>) =>
        props.onChange(event.currentTarget.value)
      }
    />
  );
}

export interface TextAreaFieldProps extends BaseProps {
  value: string;
  onChange: (value: string) => void;
}

export function TextAreaField(props: TextAreaFieldProps) {
  return (
    <Textarea
      {...base(props)}
      value={props.value}
      autosize
      minRows={2}
      onChange={(event: ChangeEvent<HTMLTextAreaElement>) =>
        props.onChange(event.currentTarget.value)
      }
    />
  );
}

export interface CheckboxFieldProps {
  label: string;
  name: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  description?: string;
  disabled?: boolean;
}

export function CheckboxField(props: CheckboxFieldProps) {
  return (
    <Checkbox
      label={props.label}
      name={props.name}
      checked={props.checked}
      disabled={props.disabled ?? false}
      onChange={(event: ChangeEvent<HTMLInputElement>) =>
        props.onChange(event.currentTarget.checked)
      }
      {...(props.description !== undefined && { description: props.description })}
    />
  );
}

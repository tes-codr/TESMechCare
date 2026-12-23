import { Input } from '@mantine/core';
import type { ChangeEvent } from 'react';

// A file picker with a visible label, hint and error linked to it (BRD 22.8), like TextField.
// The browser's own picker: on a phone it offers the camera and files.

export interface FileFieldProps {
  label: string;
  name: string;
  /** Such as ".pdf,.jpg,.png"; the API checks the content again. */
  accept: string;
  onChange: (file: File | undefined) => void;
  description?: string;
  error?: string;
  disabled?: boolean;
}

export function FileField(props: FileFieldProps) {
  const id = `file-${props.name}`;
  return (
    <Input.Wrapper
      label={props.label}
      id={id}
      {...(props.description !== undefined && { description: props.description })}
      {...(props.error !== undefined && { error: props.error })}
    >
      <input
        id={id}
        name={props.name}
        type="file"
        accept={props.accept}
        disabled={props.disabled ?? false}
        aria-invalid={props.error !== undefined}
        style={{ display: 'block', marginTop: 4 }}
        onChange={(event: ChangeEvent<HTMLInputElement>) =>
          props.onChange(event.currentTarget.files?.[0])
        }
      />
    </Input.Wrapper>
  );
}

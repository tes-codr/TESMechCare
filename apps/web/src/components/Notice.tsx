import { Alert } from '@mantine/core';
import type { ReactNode } from 'react';

// A message on a screen: an error, a warning or a confirmation. Errors and warnings are
// announced to screen readers at once (role="alert"); the text always says what to do next.

export type NoticeTone = 'error' | 'warning' | 'success' | 'info';

const COLOUR: Record<NoticeTone, string> = {
  error: 'red',
  warning: 'yellow',
  success: 'green',
  info: 'blue',
};

export function Notice({
  tone,
  title,
  children,
}: {
  tone: NoticeTone;
  title?: string;
  children: ReactNode;
}) {
  const urgent = tone === 'error' || tone === 'warning';
  return (
    <Alert
      color={COLOUR[tone]}
      variant="light"
      {...(title !== undefined && { title })}
      role={urgent ? 'alert' : 'status'}
      data-tone={tone}
    >
      {children}
    </Alert>
  );
}

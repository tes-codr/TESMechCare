import { MantineProvider } from '@mantine/core';
import type { ReactNode } from 'react';
import { theme } from './theme';
import { ToastProvider } from './Toast';

/** Wraps the app (and component tests) with the shared theme and the toast messages. */
export function AppProviders({ children }: { children: ReactNode }) {
  return (
    <MantineProvider theme={theme} defaultColorScheme="light">
      <ToastProvider>{children}</ToastProvider>
    </MantineProvider>
  );
}

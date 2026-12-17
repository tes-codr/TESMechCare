import { createTheme } from '@mantine/core';

// One theme for the whole app (architecture 10, D-021). Screens never style Mantine directly;
// they use the shared components, which read these values.
export const theme = createTheme({
  primaryColor: 'indigo',
  defaultRadius: 'sm',
  fontFamily:
    'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif',
  headings: { fontWeight: '600' },
});

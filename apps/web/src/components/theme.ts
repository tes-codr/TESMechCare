import { type MantineColorsTuple, createTheme } from '@mantine/core';

// One theme for the whole app (architecture 10, D-021, D-087). Values mirror the design tokens
// in tokens.css, which the shared components read; screens never style Mantine directly.

const accent: MantineColorsTuple = [
  '#eef4ff',
  '#dbe7fe',
  '#b9cffd',
  '#8fb2fb',
  '#5f8ef7',
  '#3a6ff0',
  '#2558d9',
  '#1d46b0',
  '#1a3c8f',
  '#172f6b',
];

const gray: MantineColorsTuple = [
  '#f8f9fb',
  '#f1f3f6',
  '#e4e7ec',
  '#d0d5dd',
  '#98a2b3',
  '#667085',
  '#475467',
  '#344054',
  '#1d2939',
  '#101828',
];

export const theme = createTheme({
  colors: { accent, gray },
  primaryColor: 'accent',
  primaryShade: 6,
  black: '#101828',
  defaultRadius: 'md',
  fontFamily: 'var(--mc-font)',
  fontFamilyMonospace: 'var(--mc-font-mono)',
  focusRing: 'auto',
  fontSizes: { xs: '0.75rem', sm: '0.875rem', md: '1rem', lg: '1.125rem', xl: '1.25rem' },
  lineHeights: { xs: '1.4', sm: '1.45', md: '1.5', lg: '1.5', xl: '1.4' },
  // 8-pixel grid, with a 12-pixel step between the small and the medium gap.
  spacing: { xs: '8px', sm: '12px', md: '16px', lg: '24px', xl: '32px' },
  radius: { xs: '4px', sm: '6px', md: '8px', lg: '12px', xl: '16px' },
  shadows: {
    xs: 'var(--mc-shadow-xs)',
    sm: 'var(--mc-shadow-sm)',
    md: 'var(--mc-shadow-md)',
    lg: 'var(--mc-shadow-lg)',
    xl: 'var(--mc-shadow-lg)',
  },
  headings: {
    fontFamily: 'var(--mc-font)',
    fontWeight: '600',
    sizes: {
      h1: { fontSize: 'var(--mc-h1)', lineHeight: '1.25' },
      h2: { fontSize: 'var(--mc-h2)', lineHeight: '1.3' },
      h3: { fontSize: 'var(--mc-h3)', lineHeight: '1.35' },
      h4: { fontSize: 'var(--mc-h4)', lineHeight: '1.4' },
    },
  },
  components: {
    Button: { defaultProps: { radius: 'md' } },
    Input: { defaultProps: { radius: 'md' } },
    Modal: { defaultProps: { radius: 'lg', centered: true } },
  },
});

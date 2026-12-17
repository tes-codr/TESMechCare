// Shared components (D-021): screens import from here, and use Mantine directly only for
// layout primitives (ESLint enforces it).
export { AppLayout, MAIN_ID, type AppLayoutProps, type NavItem } from './AppLayout';
export { AppProviders } from './AppProviders';
export { Button, type ButtonProps, type ButtonVariant } from './Button';
export { PageHeader } from './PageHeader';
export { STATUSES, StatusBadge, type StatusTone } from './StatusBadge';
export {
  PasswordField,
  TextField,
  type PasswordFieldProps,
  type TextFieldProps,
} from './TextField';
export { theme } from './theme';

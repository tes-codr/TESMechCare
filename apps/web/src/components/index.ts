// Shared components (D-021): screens import from here, and use Mantine directly only for
// layout primitives (ESLint enforces it).
export { AppLayout, MAIN_ID, type AppLayoutProps, type NavItem } from './AppLayout';
export { AppProviders } from './AppProviders';
export { Button, type ButtonProps, type ButtonVariant } from './Button';
export { FileField, type FileFieldProps } from './FileField';
export {
  CheckboxField,
  NumberField,
  SelectField,
  TextAreaField,
  type CheckboxFieldProps,
  type NumberFieldProps,
  type SelectFieldProps,
  type TextAreaFieldProps,
} from './FormFields';
export { Notice, type NoticeTone } from './Notice';
export { PageHeader } from './PageHeader';
export { BodyText, Panel } from './Panel';
export { STATUSES, StatusBadge, type StatusTone } from './StatusBadge';
export {
  PasswordField,
  TextField,
  type PasswordFieldProps,
  type TextFieldProps,
} from './TextField';
export { theme } from './theme';

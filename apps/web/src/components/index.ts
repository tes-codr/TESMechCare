// Shared components (D-021): screens import from here, and use Mantine directly only for
// layout primitives (ESLint enforces it).
export { AppLayout, MAIN_ID, type AppLayoutProps, type NavItem } from './AppLayout';
export { AppProviders } from './AppProviders';
export { Button, type ButtonProps, type ButtonVariant } from './Button';
export { ConfirmDialog } from './ConfirmDialog';
export {
  DataTable,
  type DataColumn,
  type DataTableProps,
  type FilterChip,
  type Paging,
} from './DataTable';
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
export { PageHeader, type Breadcrumb } from './PageHeader';
export { BodyText, Card, Detail, DetailList, FormSection, Panel } from './Panel';
export { StatCard } from './StatCard';
export { STATUSES, StatusBadge, type StatusTone } from './StatusBadge';
export {
  PasswordField,
  TextField,
  type PasswordFieldProps,
  type TextFieldProps,
} from './TextField';
export { theme } from './theme';
export { ToastProvider, useToast, type ToastTone } from './Toast';

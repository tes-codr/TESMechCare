import { ApiError } from '../access/api';

// Types and helpers for the tenant screens (M1-10). The API checks every value again.

export interface ModuleState {
  code: string;
  name: string;
  dependsOn: string[];
  state: 'active' | 'inactive';
}

export interface TenantSummary {
  id: string;
  name: string;
  status: string;
  createdAt: string;
  activeModules: string[];
}

export interface TenantDetail {
  id: string;
  name: string;
  legalName: string | null;
  status: string;
  timezone: string;
  currency: string;
  locale: string;
  dateFormat: string;
  servicePhone: string | null;
  createdAt: string;
  version: number;
  modules: ModuleState[];
  fileControls: { scanNewUploads: boolean; cleanOnly: boolean; customerFileAccess: boolean } | null;
  firstAdminInvitedAt: string | null;
}

/** V1 modules with their dependencies, for the create form (the API reads the catalogue). */
export const V1_MODULE_OPTIONS: readonly { code: string; name: string; dependsOn: string[] }[] = [
  { code: 'REGISTRY', name: 'Machine Registry', dependsOn: [] },
  { code: 'CUSTOMER', name: 'Customer Management', dependsOn: [] },
  { code: 'INSTALLATION', name: 'Installation & Commissioning', dependsOn: ['REGISTRY'] },
  { code: 'WARRANTY', name: 'Warranty & Guarantee', dependsOn: ['REGISTRY'] },
  { code: 'SERVICE', name: 'Service Management', dependsOn: ['REGISTRY'] },
  { code: 'MAINTENANCE', name: 'Preventive Maintenance', dependsOn: ['REGISTRY'] },
  { code: 'AMC', name: 'AMC Management', dependsOn: ['REGISTRY'] },
  { code: 'SPARES', name: 'Spare Parts', dependsOn: ['REGISTRY'] },
  { code: 'PORTAL', name: 'Customer Portal', dependsOn: ['REGISTRY'] },
  { code: 'ANALYTICS', name: 'Analytics', dependsOn: [] },
];

export const DATE_FORMAT_OPTIONS = ['DD-MM-YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD', 'MM/DD/YYYY'].map(
  (value) => ({ value, label: value }),
);

export const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

/** Field errors from a VALIDATION_FAILED answer, by the field's path. */
export function fieldErrors(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError) || error.code !== 'VALIDATION_FAILED') return {};
  if (!Array.isArray(error.details)) return {};
  return Object.fromEntries(
    (error.details as { path: string; message: string }[]).map((d) => [d.path, d.message]),
  );
}

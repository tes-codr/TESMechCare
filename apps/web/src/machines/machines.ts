// Types and helpers for the machine screens (M2-6). The API checks every value, the caller's
// machine scope and who may change or approve again.

export interface MachineSummary {
  id: string;
  serial: string | null;
  serialMissingReason: string | null;
  model: string;
  manufacturer: string;
  owner: string;
  operator: string | null;
  site: string;
  lifecycleStatus: string;
  approvalStatus: string;
}

export interface MachinesPage {
  items: MachineSummary[];
  total: number;
  page: number;
  pageSize: number;
}

interface Named {
  id: string;
  name: string;
}

export interface MachineComponent {
  id: string;
  componentId: string | null;
  name: string;
  serial: string | null;
  installedAt: string | null;
  removedAt: string | null;
  version: number;
}

export interface ConfigurationEntry {
  name: string;
  value: string;
}

export interface MachineDetail {
  id: string;
  serial: string | null;
  serialMissingReason: string | null;
  manufacturer: Named;
  model: Named;
  owner: Named;
  operator: Named | null;
  payingCustomer: Named & { kind: 'owner' | 'operator' };
  site: Named;
  manufactureDate: string | null;
  deliveryDate: string | null;
  installationDate: string | null;
  activationDate: string | null;
  retirementDate: string | null;
  lifecycleStatus: string;
  approvalStatus: 'approved' | 'pending' | 'rejected';
  rejectionReason: string | null;
  connectivityMode: string;
  operatingStatus: string;
  commercialRefs: string | null;
  servicingDistributor: Named | null;
  sellingDistributor: Named | null;
  createdByDistributor: Named | null;
  version: number;
  configuration: ConfigurationEntry[];
  components: MachineComponent[];
  usable: boolean;
  canChange: boolean;
  canApprove: boolean;
  canResubmit: boolean;
  /** M2-7: owner, operator, payer and distributor changes, replace and retire. */
  canTransfer: boolean;
  replacedBy: string | null;
  replaces: string | null;
}

/** How a machine is named on screen: its serial, or the reason it has none. */
export const serialText = (m: Pick<MachineSummary, 'serial' | 'serialMissingReason'>) =>
  m.serial ?? `No serial (${m.serialMissingReason ?? 'reason not given'})`;

/** The status people need first: approval until approved, then the life cycle. */
export const statusOf = (m: Pick<MachineSummary, 'approvalStatus' | 'lifecycleStatus'>) =>
  m.approvalStatus === 'approved' ? m.lifecycleStatus : m.approvalStatus;

export const CONNECTIVITY_LABEL: Record<string, string> = {
  not_configured: 'Not set up',
  connected: 'Connected',
  non_connected: 'Not connected',
};

/** Silence never means stopped (BRD rule): unknown is shown as such. */
export const OPERATING_LABEL: Record<string, string> = {
  unknown: 'Unknown',
  running: 'Running',
  idle: 'Idle',
  stopped: 'Stopped',
  fault: 'Fault',
};

export const STATUS_FILTER_LABEL: Record<string, string> = {
  pending: 'Waiting for approval',
  rejected: 'Rejected',
  registered: 'Registered',
  installed: 'Installed',
  active: 'Active',
  retired: 'Retired',
  replaced: 'Replaced',
};

/** The machine a refused serial belongs to, when the caller may open it (D-078). */
export function serialOwner(details: unknown): string | null {
  if (details === null || typeof details !== 'object') return null;
  const id = (details as { machineId?: unknown }).machineId;
  return typeof id === 'string' ? id : null;
}

/** An empty input means "not given": null for the API. */
export const orNull = (value: string) => (value.trim() === '' ? null : value.trim());

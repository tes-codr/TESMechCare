import { Badge } from '@mantine/core';

// One look for every status in the app. Each status has a label and a colour; colour is never
// the only signal, the label is always shown. An unknown status shows its raw value in grey
// instead of guessing a meaning.

export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

const TONE_COLOUR: Record<StatusTone, string> = {
  neutral: 'gray',
  info: 'blue',
  success: 'green',
  warning: 'yellow',
  danger: 'red',
};

/** Statuses used so far (people, tenants, modules, distributors). Later tasks add theirs. */
export const STATUSES: Record<string, { label: string; tone: StatusTone }> = {
  invited: { label: 'Invited', tone: 'info' },
  not_invited: { label: 'Not invited', tone: 'neutral' },
  invitation_sent: { label: 'Invitation sent', tone: 'info' },
  invitation_expired: { label: 'Invitation expired', tone: 'warning' },
  invitation_cancelled: { label: 'Invitation cancelled', tone: 'neutral' },
  active: { label: 'Active', tone: 'success' },
  suspended: { label: 'Suspended', tone: 'warning' },
  inactive: { label: 'Inactive', tone: 'neutral' },
  deactivated: { label: 'Deactivated', tone: 'neutral' },
  // Machines (M2-6): approval, then life cycle.
  pending: { label: 'Waiting for approval', tone: 'warning' },
  rejected: { label: 'Rejected', tone: 'danger' },
  registered: { label: 'Registered', tone: 'info' },
  installed: { label: 'Installed', tone: 'info' },
  retired: { label: 'Retired', tone: 'neutral' },
  replaced: { label: 'Replaced', tone: 'neutral' },
  // Ownership changes (M2-7).
  change_applied: { label: 'Done', tone: 'success' },
  change_waiting: { label: 'Waiting', tone: 'info' },
  change_cancelled: { label: 'Cancelled', tone: 'neutral' },
  change_needs_review: { label: 'Needs review', tone: 'warning' },
  // Readings (M2-8).
  accepted: { label: 'Accepted', tone: 'success' },
  pending_review: { label: 'Waiting for review', tone: 'warning' },
};

export function StatusBadge({ status }: { status: string }) {
  const known = Object.hasOwn(STATUSES, status) ? STATUSES[status] : undefined;
  return (
    <Badge color={TONE_COLOUR[known?.tone ?? 'neutral']} variant="light" data-status={status}>
      {known?.label ?? status}
    </Badge>
  );
}

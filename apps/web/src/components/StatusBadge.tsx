// One look and one colour meaning for every status in the app (D-087):
//   success  done, active, accepted
//   info     in progress or in service, nothing to do
//   warning  someone needs to act
//   danger   refused or failed
//   neutral  ended, inactive or cancelled
// Colour is never the only signal: the label is always shown. An unknown status shows its raw
// value in grey instead of guessing a meaning.

export type StatusTone = 'neutral' | 'info' | 'success' | 'warning' | 'danger';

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
  installed: { label: 'Installed', tone: 'success' },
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
  const tone = known?.tone ?? 'neutral';
  return (
    <span className="mc-badge" data-tone={tone} data-status={status}>
      <span className="mc-badge-dot" aria-hidden="true" />
      {known?.label ?? status}
    </span>
  );
}

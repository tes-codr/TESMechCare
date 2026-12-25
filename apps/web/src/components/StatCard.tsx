import type { ReactNode } from 'react';

// One figure with its label, for dashboards and summaries (D-087): "Open work orders 12".
// The hint explains the figure or what to do about it; a tone marks a figure that needs action.

export function StatCard({
  label,
  value,
  hint,
  tone = 'neutral',
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  tone?: 'neutral' | 'warning' | 'danger' | 'success';
}) {
  return (
    <div className="mc-card mc-stat" data-tone={tone}>
      <div className="mc-stat-label">{label}</div>
      <div className="mc-stat-value">{value}</div>
      {hint !== undefined && <div className="mc-stat-hint">{hint}</div>}
    </div>
  );
}

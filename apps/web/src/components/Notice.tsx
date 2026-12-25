import type { ReactNode } from 'react';

// A message on a screen: an error, a warning or a confirmation. Errors and warnings are
// announced to screen readers at once (role="alert"); the text always says what to do next.
// Colours follow the status meanings (D-087); the title and text carry the meaning too.

export type NoticeTone = 'error' | 'warning' | 'success' | 'info';

export function Notice({
  tone,
  title,
  children,
}: {
  tone: NoticeTone;
  title?: string;
  children: ReactNode;
}) {
  const urgent = tone === 'error' || tone === 'warning';
  return (
    <div className="mc-notice" data-tone={tone} role={urgent ? 'alert' : 'status'}>
      <span className="mc-notice-bar" aria-hidden="true" />
      <div className="mc-notice-body">
        {title !== undefined && <div className="mc-notice-title">{title}</div>}
        <div className="mc-notice-text">{children}</div>
      </div>
    </div>
  );
}

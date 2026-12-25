import { Title } from '@mantine/core';
import type { ReactNode } from 'react';

// Surfaces (D-087). Panel: a titled section of a page, such as a form or a list, with optional
// actions in its header. Card: a plain surface. FormSection: a group of fields with its title
// and help at the side on a computer and above on a phone. Detail and DetailList: read-only
// label and value pairs, as a description list for screen readers.

export function Panel({
  title,
  description,
  actions,
  children,
}: {
  title?: string;
  description?: string;
  /** Small actions at the right of the title, such as "Edit". */
  actions?: ReactNode;
  children: ReactNode;
}) {
  const hasHeader = title !== undefined || description !== undefined || actions !== undefined;
  return (
    <section className="mc-card mc-panel">
      {hasHeader && (
        <div className="mc-panel-header">
          <div className="mc-panel-heading">
            {title !== undefined && <Title order={2}>{title}</Title>}
            {description !== undefined && <p className="mc-panel-description">{description}</p>}
          </div>
          {actions !== undefined && <div className="mc-panel-actions">{actions}</div>}
        </div>
      )}
      <div className="mc-panel-body">{children}</div>
    </section>
  );
}

export function Card({ children, padding = 'md' }: { children: ReactNode; padding?: 'sm' | 'md' }) {
  return (
    <div className="mc-card" data-padding={padding}>
      {children}
    </div>
  );
}

export function FormSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  return (
    <fieldset className="mc-form-section">
      <legend className="mc-visually-hidden">{title}</legend>
      <div className="mc-form-section-intro" aria-hidden="true">
        <div className="mc-form-section-title">{title}</div>
        {description !== undefined && <p className="mc-panel-description">{description}</p>}
      </div>
      <div className="mc-form-section-fields">{children}</div>
    </fieldset>
  );
}

export function DetailList({
  children,
  columns = 3,
}: {
  children: ReactNode;
  columns?: 1 | 2 | 3;
}) {
  return (
    <dl className="mc-details" data-columns={columns}>
      {children}
    </dl>
  );
}

export function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="mc-detail">
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

/** Body text; `dimmed` for secondary information. */
export function BodyText({
  children,
  dimmed = false,
  size = 'md',
}: {
  children: ReactNode;
  dimmed?: boolean;
  size?: 'sm' | 'md';
}) {
  return (
    <p className="mc-text" data-size={size} data-dimmed={dimmed || undefined}>
      {children}
    </p>
  );
}

import { Title } from '@mantine/core';
import type { ReactNode } from 'react';

// The top of every page (D-087): breadcrumbs, the page's single h1 with an optional status,
// a description, and the main actions. On a phone the actions move to a bar fixed at the bottom
// of the screen, within reach of the thumb; on a computer they sit at the right of the title.

export interface Breadcrumb {
  label: string;
  /** Absent for the current page. */
  href?: string;
}

export function PageHeader({
  title,
  description,
  actions,
  breadcrumbs,
  status,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  breadcrumbs?: readonly Breadcrumb[];
  /** Shown next to the title, such as a status badge. */
  status?: ReactNode;
}) {
  return (
    <header className="mc-page-header">
      {breadcrumbs !== undefined && breadcrumbs.length > 0 && (
        <nav aria-label="Breadcrumb" className="mc-breadcrumbs">
          <ol>
            {breadcrumbs.map((crumb, i) => (
              <li key={`${crumb.label}-${i}`}>
                {crumb.href !== undefined ? (
                  <a href={crumb.href}>{crumb.label}</a>
                ) : (
                  <span aria-current="page">{crumb.label}</span>
                )}
              </li>
            ))}
          </ol>
        </nav>
      )}
      <div className="mc-page-header-row">
        <div className="mc-page-title">
          <div className="mc-page-title-line">
            <Title order={1}>{title}</Title>
            {status}
          </div>
          {description !== undefined && <p className="mc-page-description">{description}</p>}
        </div>
        {actions !== undefined && <div className="mc-page-actions">{actions}</div>}
      </div>
    </header>
  );
}

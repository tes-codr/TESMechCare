import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  AppLayout,
  AppProviders,
  Button,
  DataTable,
  Detail,
  DetailList,
  MAIN_ID,
  PageHeader,
  PasswordField,
  StatCard,
  StatusBadge,
  TextField,
} from './index';

// Shared components and page layout (M1-5 f, D-021, BRD 22.8). Rendered to HTML, so the tests
// check what users and screen readers get.

const render = (node: ReactNode) => renderToString(<AppProviders>{node}</AppProviders>);
const noop = () => undefined;

describe('Button', () => {
  it('is a plain button by default, so it never submits a form by accident', () => {
    const html = render(<Button>Save</Button>);
    expect(html).toContain('type="button"');
    expect(html).toContain('Save');
  });

  it('can submit when asked', () => {
    expect(render(<Button type="submit">Send</Button>)).toContain('type="submit"');
  });

  it('is disabled and shows a loader while loading', () => {
    const html = render(<Button loading>Save</Button>);
    expect(html).toMatch(/<button[^>]*disabled/);
    expect(html).toContain('data-loading="true"');
  });
});

describe('TextField and PasswordField', () => {
  it('links the label, hint and error to the input', () => {
    const html = render(
      <TextField
        label="Email"
        name="email"
        type="email"
        value=""
        onChange={noop}
        description="We send the invitation here"
        error="Enter an email address"
        required
      />,
    );
    const id = /<input[^>]*id="([^"]+)"/.exec(html)?.[1];
    expect(id).toBeDefined();
    expect(html).toContain(`for="${id}"`);
    expect(html).toMatch(/<input[^>]*aria-invalid="true"/);
    expect(html).toMatch(/<input[^>]*aria-describedby="[^"]*"/);
    expect(html).toContain('Enter an email address');
    expect(html).toContain('We send the invitation here');
    expect(html).toMatch(/<input[^>]*required/);
  });

  it('password fields allow password managers and pasting (architecture 8.2)', () => {
    const html = render(
      <PasswordField label="Password" name="password" value="" onChange={noop} />,
    );
    expect(html).toMatch(/<input[^>]*type="password"/);
    expect(html).toMatch(/<input[^>]*autocomplete="current-password"/i);
    expect(html).not.toMatch(/onpaste/i);
    const setting = render(
      <PasswordField
        label="New password"
        name="password"
        value=""
        onChange={noop}
        autoComplete="new-password"
      />,
    );
    expect(setting).toMatch(/<input[^>]*autocomplete="new-password"/i);
  });
});

describe('StatusBadge', () => {
  it('shows a label for known statuses', () => {
    expect(render(<StatusBadge status="invited" />)).toContain('Invited');
    expect(render(<StatusBadge status="suspended" />)).toContain('Suspended');
  });

  it('shows the raw value for an unknown status, never a guessed meaning', () => {
    const html = render(<StatusBadge status="pending_review" />);
    expect(html).toContain('pending_review');
    expect(render(<StatusBadge status="constructor" />)).toContain('constructor');
  });
});

describe('PageHeader', () => {
  it('renders the page’s one h1, its description and actions', () => {
    const html = render(
      <PageHeader
        title="Users"
        description="People who can sign in"
        actions={<Button>Invite</Button>}
      />,
    );
    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('People who can sign in');
    expect(html).toContain('Invite');
  });
});

describe('AppLayout', () => {
  const html = render(
    <AppLayout
      tenantName="Acme Machines"
      navItems={[
        { label: 'Home', href: '/', active: true },
        { label: 'Users', href: '/users' },
      ]}
    >
      <p>Page body</p>
    </AppLayout>,
  );

  it('starts with a skip link to the main region', () => {
    expect(html).toContain(`href="#${MAIN_ID}"`);
    expect(html).toMatch(new RegExp(`<main[^>]*id="${MAIN_ID}"`));
    expect(html.indexOf('Skip to main content')).toBeLessThan(html.indexOf('Page body'));
  });

  it('labels the navigation and marks the current page', () => {
    expect(html).toMatch(/<nav[^>]*aria-label="Main navigation"/);
    expect(html).toMatch(
      /<a[^>]*aria-current="page"[^>]*href="\/"|<a[^>]*href="\/"[^>]*aria-current="page"/,
    );
    expect(html.match(/aria-current="page"/g)).toHaveLength(1);
    expect(html).toContain('Users');
  });

  it('shows the tenant name and a menu button for phones', () => {
    expect(html).toContain('Acme Machines');
    expect(html).toContain('aria-label="Open navigation"');
  });
});

describe('UI refresh components (D-087)', () => {
  type Row = { id: string; serial: string; hours: number };
  const rows: Row[] = [
    { id: 'a', serial: 'SN-2', hours: 20 },
    { id: 'b', serial: 'SN-1', hours: 10 },
  ];
  const table = (data: Row[] | undefined) =>
    render(
      <DataTable
        caption="Machines"
        columns={[
          { key: 'serial', header: 'Serial', render: (r) => r.serial, sortValue: (r) => r.serial },
          { key: 'hours', header: 'Hours', render: (r) => r.hours, numeric: true },
        ]}
        rows={data}
        rowKey={(r) => r.id}
        rowAttributes={(r) => ({ 'data-machine': r.serial })}
        rowActions={() => <Button>Open</Button>}
        filters={[{ label: 'Status: Registered', onRemove: noop }]}
        paging={{ page: 1, pageSize: 20, total: 2, onPage: noop }}
        empty="No machines match."
      />,
    );

  it('UI-TABLE: a table with a caption, sortable headers, row attributes, actions and paging', () => {
    const html = table(rows);
    expect(html).toContain('<caption');
    expect(html).toContain('Machines');
    expect(html).toMatch(/<th[^>]*aria-sort="none"/);
    expect(html.match(/data-machine="SN-\d"/g)).toHaveLength(2);
    expect(html.match(/>Open</g)).toHaveLength(2);
    expect(html).toContain('aria-label="Remove filter: Status: Registered"');
    expect(html).toContain('Showing 1–2 of 2');
  });

  it('UI-TABLE: loading placeholders while loading, and the empty state with no rows', () => {
    expect(table(undefined)).toContain('aria-busy="true"');
    expect(table(undefined)).toContain('Loading machines…');
    expect(table([])).toContain('No machines match.');
    expect(table([])).not.toContain('<table');
  });

  it('UI-STATUS: every status tone has one meaning, and the label always shows', () => {
    expect(render(<StatusBadge status="accepted" />)).toContain('data-tone="success"');
    expect(render(<StatusBadge status="pending" />)).toContain('data-tone="warning"');
    expect(render(<StatusBadge status="rejected" />)).toContain('data-tone="danger"');
    expect(render(<StatusBadge status="registered" />)).toContain('data-tone="info"');
    expect(render(<StatusBadge status="retired" />)).toContain('data-tone="neutral"');
    expect(render(<StatusBadge status="retired" />)).toContain('Retired');
  });

  it('UI-HEADER: breadcrumbs mark the current page; the status sits by the one h1', () => {
    const html = render(
      <PageHeader
        title="SN-1"
        breadcrumbs={[{ label: 'All machines', href: '/machines' }, { label: 'SN-1' }]}
        status={<StatusBadge status="registered" />}
      />,
    );
    expect(html).toMatch(/<nav[^>]*aria-label="Breadcrumb"/);
    expect(html).toContain('href="/machines"');
    expect(html).toContain('aria-current="page"');
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it('UI-LAYOUT: the sidebar is grouped by area, with the user menu and sign out', () => {
    const html = render(
      <AppLayout
        tenantName="Acme Machines"
        navItems={[
          { label: 'Home', href: '/' },
          { label: 'Machines', href: '/machines', group: 'Machines', active: true },
          { label: 'People', href: '/people', group: 'Organisation' },
        ]}
        user={{ name: 'Asha Rao', email: 'asha@example.com' }}
        accountHref="/account"
        switchOrganisationHref="/choose-organisation"
        onSignOut={noop}
      >
        <p>Body</p>
      </AppLayout>,
    );
    expect(html).toContain('Organisation');
    expect(html.indexOf('>Machines<')).toBeLessThan(html.indexOf('>People<'));
    expect(html).toContain('account menu');
    expect(html).toContain('>Sign out<');
    expect(html).toContain('href="/choose-organisation"');
    // Without a logo, the tenant's initials stand in for it.
    expect(html).toContain('>AM<');
  });

  it('UI-DETAILS: read-only values are a description list; a stat card shows its figure', () => {
    const html = render(
      <DetailList>
        <Detail label="Owner">Kaveri Plastics</Detail>
      </DetailList>,
    );
    expect(html).toMatch(/<dl[^>]*>.*<dt>Owner<\/dt><dd>Kaveri Plastics<\/dd>/s);
    expect(render(<StatCard label="Open work orders" value={12} />)).toContain('12');
  });
});

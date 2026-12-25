import { AppShell, Burger, Menu, TextInput, UnstyledButton, VisuallyHidden } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import { type ReactNode, useEffect, useState } from 'react';

// The page layout for every signed-in area (architecture 10, D-087): a left sidebar grouped by
// area with the tenant's logo and name, which collapses on a computer and opens from a menu
// button on a phone (engineer and customer areas are phone-first); a top bar with the search
// box, the organisation switcher and the user menu; and one main region. A skip link lets
// keyboard users jump past the navigation (BRD 22.8).

export interface NavItem {
  label: string;
  href: string;
  active?: boolean;
  /** The sidebar group, such as "Machines" or "Organisation"; items without one come first. */
  group?: string;
}

export interface AppLayoutProps {
  /** The tenant the session is working in; absent for TES admin screens. */
  tenantName?: string;
  /** The tenant's logo; without one the sidebar shows the name's initials. */
  tenantLogoUrl?: string;
  navItems: NavItem[];
  /** The signed-in person, for the user menu. */
  user?: { name: string; email: string };
  /** My account. */
  accountHref?: string;
  /** Where to choose another organisation, when the person has more than one. */
  switchOrganisationHref?: string;
  onSignOut?: () => void;
  /** Extra controls at the right of the top bar. */
  headerActions?: ReactNode;
  children: ReactNode;
}

export const MAIN_ID = 'main-content';
const SIDEBAR_STORAGE_NAME = 'mc.sidebar.collapsed';

function initials(name: string): string {
  const words = name
    .replace(/\(.*?\)/g, '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return (
    words.length > 1 ? `${words[0]?.[0] ?? ''}${words[1]?.[0] ?? ''}` : name.slice(0, 2)
  ).toUpperCase();
}

/** Remembered per browser only; the layout works without it (private windows). */
function readCollapsed(): boolean {
  try {
    return globalThis.localStorage?.getItem(SIDEBAR_STORAGE_NAME) === '1';
  } catch {
    return false;
  }
}

function groupsOf(items: NavItem[]): [string, NavItem[]][] {
  const groups = new Map<string, NavItem[]>();
  for (const item of items) {
    const key = item.group ?? '';
    groups.set(key, [...(groups.get(key) ?? []), item]);
  }
  return [...groups];
}

export function AppLayout({
  tenantName,
  tenantLogoUrl,
  navItems,
  user,
  accountHref,
  switchOrganisationHref,
  onSignOut,
  headerActions,
  children,
}: AppLayoutProps) {
  const [opened, { toggle, close }] = useDisclosure(false);
  const [collapsed, setCollapsed] = useState(false);
  useEffect(() => setCollapsed(readCollapsed()), []);
  function toggleCollapsed() {
    setCollapsed((was) => {
      try {
        globalThis.localStorage?.setItem(SIDEBAR_STORAGE_NAME, was ? '0' : '1');
      } catch {
        // Not remembered; the toggle still works.
      }
      return !was;
    });
  }
  const brand = tenantName ?? 'MachineCare';

  return (
    <AppShell
      header={{ height: 60 }}
      navbar={{ width: 256, breakpoint: 'sm', collapsed: { mobile: !opened, desktop: collapsed } }}
      padding={0}
      className="mc-shell"
    >
      <a href={`#${MAIN_ID}`} className="skip-link">
        Skip to main content
      </a>
      <AppShell.Header className="mc-topbar">
        <div className="mc-topbar-start">
          <Burger
            opened={opened}
            onClick={toggle}
            hiddenFrom="sm"
            size="sm"
            aria-label={opened ? 'Close navigation' : 'Open navigation'}
          />
          <UnstyledButton
            className="mc-icon-button"
            visibleFrom="sm"
            onClick={toggleCollapsed}
            aria-label={collapsed ? 'Show navigation' : 'Hide navigation'}
            aria-expanded={!collapsed}
          >
            <span className="mc-icon-bars" aria-hidden="true" />
          </UnstyledButton>
          <span className="mc-product">MachineCare</span>
        </div>
        <div className="mc-topbar-search">
          <TextInput
            type="search"
            aria-label="Find anything (coming soon)"
            placeholder="Find machines, customers and people (coming soon)"
            disabled
            visibleFrom="md"
          />
        </div>
        <div className="mc-topbar-end">
          {tenantName !== undefined &&
            (switchOrganisationHref !== undefined ? (
              <a className="mc-org-switch" href={switchOrganisationHref}>
                <VisuallyHidden>Organisation: </VisuallyHidden>
                <span className="mc-org-name">{tenantName}</span>
                <span className="mc-org-action">Switch</span>
              </a>
            ) : (
              <span className="mc-org-switch mc-org-switch-static">
                <VisuallyHidden>Organisation: </VisuallyHidden>
                <span className="mc-org-name">{tenantName}</span>
              </span>
            ))}
          {headerActions}
          {user !== undefined && (
            <Menu position="bottom-end" width={240} shadow="md">
              <Menu.Target>
                {/* Named by the visible name (hidden on phones, still read out), plus what it opens. */}
                <UnstyledButton className="mc-user">
                  <span className="mc-avatar" aria-hidden="true">
                    {initials(user.name)}
                  </span>
                  <span className="mc-user-name">{user.name}</span>
                  <VisuallyHidden>account menu</VisuallyHidden>
                </UnstyledButton>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>
                  <span className="mc-menu-name">{user.name}</span>
                  <span className="mc-menu-email">{user.email}</span>
                </Menu.Label>
                {accountHref !== undefined && (
                  <Menu.Item component="a" href={accountHref}>
                    My account
                  </Menu.Item>
                )}
                {switchOrganisationHref !== undefined && (
                  <Menu.Item component="a" href={switchOrganisationHref}>
                    Switch organisation
                  </Menu.Item>
                )}
              </Menu.Dropdown>
            </Menu>
          )}
          {onSignOut !== undefined && (
            <button type="button" className="mc-signout" onClick={onSignOut}>
              Sign out
            </button>
          )}
        </div>
      </AppShell.Header>
      <AppShell.Navbar className="mc-sidebar" aria-label="Main navigation" component="nav">
        <div className="mc-tenant">
          {tenantLogoUrl !== undefined ? (
            <img className="mc-tenant-logo" src={tenantLogoUrl} alt="" />
          ) : (
            <span className="mc-tenant-mark" aria-hidden="true">
              {initials(brand)}
            </span>
          )}
          <span className="mc-tenant-text">
            <span className="mc-tenant-name">{brand}</span>
            {tenantName !== undefined && <span className="mc-tenant-sub">MachineCare</span>}
          </span>
        </div>
        <div className="mc-nav">
          {groupsOf(navItems).map(([group, items]) => (
            <div key={group || 'main'} className="mc-nav-group">
              {group !== '' && <div className="mc-nav-heading">{group}</div>}
              <ul className="mc-nav-list">
                {items.map((item) => (
                  <li key={item.href}>
                    <a
                      href={item.href}
                      className="mc-nav-link"
                      data-active={item.active === true || undefined}
                      {...(item.active === true && { 'aria-current': 'page' as const })}
                      onClick={close}
                    >
                      {item.label}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </AppShell.Navbar>
      <AppShell.Main id={MAIN_ID} tabIndex={-1} className="mc-main">
        <div className="mc-content">{children}</div>
      </AppShell.Main>
    </AppShell>
  );
}

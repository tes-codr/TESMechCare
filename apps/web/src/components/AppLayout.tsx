import { AppShell, Box, Burger, Group, NavLink, Text, VisuallyHidden } from '@mantine/core';
import { useDisclosure } from '@mantine/hooks';
import type { ReactNode } from 'react';

// The page layout for every signed-in area (architecture 10): header with product and
// tenant, navigation that collapses behind a menu button on phones (engineer and customer
// areas are phone-first), and one main region. A skip link lets keyboard users jump past
// the navigation (BRD 22.8).

export interface NavItem {
  label: string;
  href: string;
  active?: boolean;
}

export interface AppLayoutProps {
  /** The tenant the session is working in; absent for TES admin screens. */
  tenantName?: string;
  navItems: NavItem[];
  /** Shown at the right of the header, such as a sign-out button. */
  headerActions?: ReactNode;
  children: ReactNode;
}

export const MAIN_ID = 'main-content';

export function AppLayout({ tenantName, navItems, headerActions, children }: AppLayoutProps) {
  const [opened, { toggle, close }] = useDisclosure(false);
  return (
    <AppShell
      header={{ height: 56 }}
      navbar={{ width: 240, breakpoint: 'sm', collapsed: { mobile: !opened } }}
      padding="md"
    >
      <a href={`#${MAIN_ID}`} className="skip-link">
        Skip to main content
      </a>
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between" wrap="nowrap">
          <Group gap="sm" wrap="nowrap">
            <Burger
              opened={opened}
              onClick={toggle}
              hiddenFrom="sm"
              size="sm"
              aria-label={opened ? 'Close navigation' : 'Open navigation'}
            />
            <Text fw={700}>MachineCare</Text>
          </Group>
          {/* The tenant name shrinks and truncates, so the actions always fit on a phone. */}
          <Group gap="sm" wrap="nowrap" miw={0} justify="flex-end" style={{ flex: 1 }}>
            {tenantName !== undefined && (
              <Text size="sm" c="dimmed" truncate miw={0}>
                <VisuallyHidden>Organisation: </VisuallyHidden>
                {tenantName}
              </Text>
            )}
            <Box style={{ flexShrink: 0 }}>{headerActions}</Box>
          </Group>
        </Group>
      </AppShell.Header>
      <AppShell.Navbar p="xs" aria-label="Main navigation" component="nav">
        {navItems.map((item) => (
          <NavLink
            key={item.href}
            href={item.href}
            label={item.label}
            active={item.active ?? false}
            {...(item.active === true && { 'aria-current': 'page' as const })}
            onClick={close}
          />
        ))}
      </AppShell.Navbar>
      <AppShell.Main id={MAIN_ID} tabIndex={-1}>
        {children}
      </AppShell.Main>
    </AppShell>
  );
}

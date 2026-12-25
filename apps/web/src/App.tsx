import { Stack } from '@mantine/core';
import type { ReactNode } from 'react';
import { BrowserRouter, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { AcceptInvitationPage } from './access/AcceptInvitationPage';
import { AccountPage } from './access/AccountPage';
import { ChooseOrganisationPage } from './access/ChooseOrganisationPage';
import { ForgotPasswordPage } from './access/ForgotPasswordPage';
import { ResetPasswordPage } from './access/ResetPasswordPage';
import { SignInPage } from './access/SignInPage';
import { api } from './access/api';
import { RequireSession, homeFor, useSession } from './access/session';
import { AuditLogPage } from './audit/AuditLogPage';
import { PlatformAuditPage } from './audit/PlatformAuditPage';
import { CataloguePage } from './catalogue/CataloguePage';
import { ModelPage } from './catalogue/ModelPage';
import { AppLayout, BodyText, PageHeader } from './components';
import { AddCustomerPage } from './customers/AddCustomerPage';
import { CustomerPage } from './customers/CustomerPage';
import { CustomersPage } from './customers/CustomersPage';
import { ImportPage } from './imports/ImportPage';
import { MachinePage } from './machines/MachinePage';
import { MachinesPage } from './machines/MachinesPage';
import { ChangesToReviewPage } from './machines/OwnershipPanels';
import { PrintLabelsPage, ScannedLabelPage } from './machines/QrPages';
import { ReadingsToReviewPage } from './machines/ReadingsPanels';
import { RegisterMachinePage } from './machines/RegisterMachinePage';
import { CompanyProfilePage } from './organisation/CompanyProfilePage';
import { ModulesPage } from './organisation/ModulesPage';
import { OrganisationSettingsPage } from './organisation/OrganisationSettingsPage';
import { AddPersonPage } from './people/AddPersonPage';
import { DistributorsPage } from './people/DistributorsPage';
import { OrgUnitsPage } from './people/OrgUnitsPage';
import { PeoplePage } from './people/PeoplePage';
import { PersonPage } from './people/PersonPage';
import { TeamsPage } from './people/TeamsPage';
import { CreateTenantPage } from './platform/CreateTenantPage';
import { PlatformSettingsPage } from './platform/PlatformSettingsPage';
import { TenantDetailPage } from './platform/TenantDetailPage';
import { TenantsPage } from './platform/TenantsPage';

// Screens for M1-6 (Sign in, Choose organisation, My account) and M1-10 (TES admin: Tenants,
// Create tenant, a tenant's status, modules and first administrator, Platform settings; tenant
// admin: Company profile, Organisation settings, Modules). Menus come from /auth/me and only
// decide what is shown; the API checks every request.

function SignedInLayout({ children }: { children: ReactNode }) {
  const { me } = useSession();
  const location = useLocation();
  const navigate = useNavigate();
  // Without an organisation, only My account works; home sends them to choose one.
  if (
    (me.session.kind === 'choose_tenant' || me.session.kind === 'no_tenant') &&
    location.pathname === '/'
  ) {
    return <Navigate to={homeFor(me)} replace />;
  }
  if (me.session.kind === 'platform' && location.pathname === '/') {
    return <Navigate to="/platform/tenants" replace />;
  }
  const can = (permission: string) => me.permissions.includes(permission);
  const items: { label: string; href: string; group?: string }[] =
    me.session.kind === 'platform'
      ? [
          { label: 'Tenants', href: '/platform/tenants', group: 'Platform' },
          { label: 'Create tenant', href: '/platform/tenants/new', group: 'Platform' },
          { label: 'Platform settings', href: '/platform/settings', group: 'Platform' },
          { label: 'Platform audit', href: '/platform/audit', group: 'Platform' },
          { label: 'My account', href: '/account', group: 'Account' },
        ]
      : [
          { label: 'Home', href: '/' },
          ...(can('machines.view') && me.modules.includes('REGISTRY')
            ? [{ label: 'Machines', href: '/machines', group: 'Machines' }]
            : []),
          ...(can('machines.approve') && me.modules.includes('REGISTRY')
            ? [{ label: 'Approvals', href: '/machines/approvals', group: 'Machines' }]
            : []),
          ...(can('readings.review') && me.modules.includes('REGISTRY')
            ? [
                {
                  label: 'Readings to review',
                  href: '/machines/readings-to-review',
                  group: 'Machines',
                },
              ]
            : []),
          // Part of Machine Registry: shown only when that module is on (the API checks too).
          ...(can('catalogue.view') && me.modules.includes('REGISTRY')
            ? [{ label: 'Catalogue', href: '/catalogue', group: 'Machines' }]
            : []),
          ...(can('customers.view') && me.modules.includes('CUSTOMER')
            ? [{ label: 'Customers', href: '/customers', group: 'Customers' }]
            : []),
          ...((can('customers.manage') || can('machines.manage')) && me.modules.includes('REGISTRY')
            ? [{ label: 'Import', href: '/imports', group: 'Customers' }]
            : []),
          ...(can('memberships.view')
            ? [{ label: 'People', href: '/people', group: 'Organisation' }]
            : []),
          ...(can('distributors.view')
            ? [{ label: 'Distributors', href: '/distributors', group: 'Organisation' }]
            : []),
          ...(can('teams.view') ? [{ label: 'Teams', href: '/teams', group: 'Organisation' }] : []),
          ...(can('org_units.view')
            ? [{ label: 'Org units', href: '/org-units', group: 'Organisation' }]
            : []),
          ...(can('tenant.profile.view')
            ? [{ label: 'Company profile', href: '/organisation/profile', group: 'Organisation' }]
            : []),
          ...(can('tenant.settings.view')
            ? [
                {
                  label: 'Organisation settings',
                  href: '/organisation/settings',
                  group: 'Organisation',
                },
              ]
            : []),
          ...(can('tenant.modules.view')
            ? [{ label: 'Modules', href: '/organisation/modules', group: 'Organisation' }]
            : []),
          ...(can('audit.view')
            ? [{ label: 'Audit log', href: '/audit', group: 'Organisation' }]
            : []),
          { label: 'My account', href: '/account', group: 'Account' },
        ];
  const navItems = items.map((item) => ({
    ...item,
    active:
      item.href === location.pathname ||
      (item.href === '/catalogue' && location.pathname.startsWith('/catalogue/')) ||
      (item.href === '/machines' &&
        /^\/machines\/(new|changes-to-review|labels\/print|[0-9a-f-]{36})$/.test(
          location.pathname,
        )) ||
      (item.href === '/customers' && location.pathname.startsWith('/customers/')) ||
      (item.href === '/people' && /^\/people\/[0-9a-f-]{36}$/.test(location.pathname)) ||
      (item.href === '/platform/tenants' &&
        /^\/platform\/tenants\/[0-9a-f-]{36}$/.test(location.pathname)),
  }));
  async function signOut() {
    await api('POST', '/auth/sign-out').catch(() => undefined);
    void navigate('/sign-in', { replace: true });
  }
  return (
    <AppLayout
      navItems={navItems}
      {...(me.session.tenant !== null && { tenantName: me.session.tenant.name })}
      user={{ name: me.user.name, email: me.user.email }}
      accountHref="/account"
      {...(me.memberships.length > 1 && { switchOrganisationHref: '/choose-organisation' })}
      onSignOut={() => void signOut()}
    >
      {children}
    </AppLayout>
  );
}

function HomePage() {
  const { me } = useSession();
  return (
    <Stack gap="md">
      <PageHeader
        title={`Welcome, ${me.user.name}`}
        description={`You are working in ${me.session.tenant?.name ?? 'your organisation'}.`}
      />
      <BodyText dimmed>Your work queues arrive with the next milestones.</BodyText>
    </Stack>
  );
}

const signedIn = (page: ReactNode, withLayout = true) => (
  <RequireSession>{withLayout ? <SignedInLayout>{page}</SignedInLayout> : page}</RequireSession>
);

/** TES admin screens; a tenant session goes home (the API refuses it anyway). */
function PlatformOnly({ children }: { children: ReactNode }) {
  const { me } = useSession();
  return me.session.kind === 'platform' ? children : <Navigate to="/" replace />;
}

/** Tenant screens; a TES admin session has no organisation. */
function TenantOnly({ children }: { children: ReactNode }) {
  const { me } = useSession();
  return me.session.kind === 'tenant' ? children : <Navigate to="/" replace />;
}

const platform = (page: ReactNode) => signedIn(<PlatformOnly>{page}</PlatformOnly>);
const tenant = (page: ReactNode) => signedIn(<TenantOnly>{page}</TenantOnly>);

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/sign-in" element={<SignInPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
      {/* A scanned QR label (M2-9): public card, or the machine when signed in. */}
      <Route path="/q/:token" element={<ScannedLabelPage />} />
      <Route path="/choose-organisation" element={signedIn(<ChooseOrganisationPage />, false)} />
      <Route path="/account" element={signedIn(<AccountPage />)} />
      <Route path="/platform/tenants" element={platform(<TenantsPage />)} />
      <Route path="/platform/tenants/new" element={platform(<CreateTenantPage />)} />
      <Route path="/platform/tenants/:id" element={platform(<TenantDetailPage />)} />
      <Route path="/platform/settings" element={platform(<PlatformSettingsPage />)} />
      <Route path="/platform/audit" element={platform(<PlatformAuditPage />)} />
      <Route path="/audit" element={tenant(<AuditLogPage />)} />
      <Route path="/customers" element={tenant(<CustomersPage />)} />
      <Route path="/customers/new" element={tenant(<AddCustomerPage />)} />
      <Route path="/customers/:id" element={tenant(<CustomerPage />)} />
      <Route path="/machines" element={tenant(<MachinesPage />)} />
      <Route path="/machines/approvals" element={tenant(<MachinesPage approvals />)} />
      <Route path="/machines/new" element={tenant(<RegisterMachinePage />)} />
      <Route path="/machines/changes-to-review" element={tenant(<ChangesToReviewPage />)} />
      <Route path="/machines/readings-to-review" element={tenant(<ReadingsToReviewPage />)} />
      <Route path="/machines/labels/print" element={tenant(<PrintLabelsPage />)} />
      <Route path="/machines/:id" element={tenant(<MachinePage />)} />
      <Route path="/imports" element={tenant(<ImportPage />)} />
      <Route path="/catalogue" element={tenant(<CataloguePage />)} />
      <Route path="/catalogue/models/:id" element={tenant(<ModelPage />)} />
      <Route path="/people" element={tenant(<PeoplePage />)} />
      <Route path="/people/new" element={tenant(<AddPersonPage />)} />
      <Route path="/people/:id" element={tenant(<PersonPage />)} />
      <Route path="/distributors" element={tenant(<DistributorsPage />)} />
      <Route path="/teams" element={tenant(<TeamsPage />)} />
      <Route path="/org-units" element={tenant(<OrgUnitsPage />)} />
      <Route path="/organisation/profile" element={tenant(<CompanyProfilePage />)} />
      <Route path="/organisation/settings" element={tenant(<OrganisationSettingsPage />)} />
      <Route path="/organisation/modules" element={tenant(<ModulesPage />)} />
      <Route path="/" element={signedIn(<HomePage />)} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <AppRoutes />
    </BrowserRouter>
  );
}

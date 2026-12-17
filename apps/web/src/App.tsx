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
import { AppLayout, BodyText, Button, PageHeader } from './components';

// Screens for M1-6: Sign in, Choose organisation, My account, and a placeholder home until the
// first area screens arrive. Menus come from /auth/me; the API still checks every request.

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
  const items = [
    { label: 'Home', href: '/' },
    { label: 'My account', href: '/account' },
    ...(me.memberships.length > 1
      ? [{ label: 'Switch organisation', href: '/choose-organisation' }]
      : []),
  ].map((item) => ({ ...item, active: item.href === location.pathname }));
  async function signOut() {
    await api('POST', '/auth/sign-out').catch(() => undefined);
    void navigate('/sign-in', { replace: true });
  }
  return (
    <AppLayout
      navItems={items}
      {...(me.session.tenant !== null && { tenantName: me.session.tenant.name })}
      headerActions={
        <Button variant="secondary" onClick={() => void signOut()}>
          Sign out
        </Button>
      }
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
        description={
          me.session.kind === 'platform'
            ? 'TES admin area. Tenant management arrives in M1-10.'
            : `You are working in ${me.session.tenant?.name ?? 'your organisation'}.`
        }
      />
      <BodyText dimmed>Your work queues arrive with the next milestones.</BodyText>
    </Stack>
  );
}

const signedIn = (page: ReactNode, withLayout = true) => (
  <RequireSession>{withLayout ? <SignedInLayout>{page}</SignedInLayout> : page}</RequireSession>
);

export function AppRoutes() {
  return (
    <Routes>
      <Route path="/sign-in" element={<SignInPage />} />
      <Route path="/forgot-password" element={<ForgotPasswordPage />} />
      <Route path="/reset-password" element={<ResetPasswordPage />} />
      <Route path="/accept-invitation" element={<AcceptInvitationPage />} />
      <Route path="/choose-organisation" element={signedIn(<ChooseOrganisationPage />, false)} />
      <Route path="/account" element={signedIn(<AccountPage />)} />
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

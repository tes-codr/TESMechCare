import { Container, Stack } from '@mantine/core';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { Button, Notice, PageHeader, Panel } from '../components';
import { api, describeError } from './api';
import { useSession } from './session';

// Choose tenant (architecture 10, Access): for people in several organisations, and a clear
// message for people in none. The choice goes to the API, which keeps it in the session; the
// organisation is never sent with later requests.

const ROLE_LABEL: Record<string, string> = {
  tenant_admin: 'Administrator',
  management: 'Management',
  service_manager: 'Service manager',
  contract_manager: 'Contract manager',
  engineer: 'Engineer',
  distributor_admin: 'Distributor administrator',
  distributor_engineer: 'Distributor engineer',
};

export function ChooseOrganisationPage() {
  const { me, reload } = useSession();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();

  async function choose(membershipId: string) {
    setBusy(membershipId);
    setError(undefined);
    try {
      await api('POST', '/auth/switch-tenant', { membershipId });
      await reload();
      void navigate('/', { replace: true });
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(undefined);
    }
  }

  async function signOut() {
    await api('POST', '/auth/sign-out').catch(() => undefined);
    void navigate('/sign-in', { replace: true });
  }

  return (
    <Container size={480} px="md" py={{ base: 'xl', sm: 64 }}>
      <Stack gap="lg">
        <PageHeader title="Choose an organisation" description={`Signed in as ${me.user.email}`} />
        {error !== undefined && <Notice tone="error">{error}</Notice>}
        {me.memberships.length === 0 ? (
          <Notice tone="warning" title="No organisation yet">
            Your account is not part of any organisation. Ask your administrator to send you an
            invitation, then sign in again.
          </Notice>
        ) : (
          <Panel description="You work for more than one organisation. Choose where to work now; you can switch later.">
            <Stack gap="sm">
              {me.memberships.map((m) => (
                <Button
                  key={m.membershipId}
                  variant={m.membershipId === me.session.membershipId ? 'primary' : 'secondary'}
                  fullWidth
                  loading={busy === m.membershipId}
                  disabled={busy !== undefined && busy !== m.membershipId}
                  onClick={() => void choose(m.membershipId)}
                >
                  {`${m.tenantName} — ${m.roles.map((r) => ROLE_LABEL[r] ?? r).join(', ')}`}
                </Button>
              ))}
            </Stack>
          </Panel>
        )}
        <Button variant="secondary" onClick={() => void navigate('/account')}>
          My account
        </Button>
        <Button variant="secondary" onClick={() => void signOut()}>
          Sign out
        </Button>
      </Stack>
    </Container>
  );
}

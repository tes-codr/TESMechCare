import { Group, Stack } from '@mantine/core';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, describeError } from '../access/api';
import { BodyText, Button, Notice, PageHeader, Panel, StatusBadge } from '../components';
import { type TenantSummary, V1_MODULE_OPTIONS, when } from './tenants';

// Tenants (TES admin, M1-10): every tenant with its status and modules. Tenant, module and
// status fields only, never a tenant's business data (rule 10).

const moduleName = (code: string) => V1_MODULE_OPTIONS.find((m) => m.code === code)?.name ?? code;

export function TenantsPage() {
  const navigate = useNavigate();
  const [tenants, setTenants] = useState<TenantSummary[] | undefined>();
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    api<{ tenants: TenantSummary[] }>('GET', '/platform/tenants')
      .then((r) => setTenants(r.tenants))
      .catch((caught: unknown) => setError(describeError(caught)));
  }, []);

  return (
    <Stack gap="lg" maw={960}>
      <PageHeader
        title="Tenants"
        description="Manufacturers using MachineCare. Open one to change its status, modules or first administrator."
        actions={
          <Button onClick={() => void navigate('/platform/tenants/new')}>Create tenant</Button>
        }
      />
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {tenants === undefined && error === undefined && <BodyText dimmed>Loading…</BodyText>}
      {tenants?.length === 0 && (
        <Panel>
          <BodyText>No tenants yet. Create the first one.</BodyText>
        </Panel>
      )}
      <Stack gap="sm" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {tenants?.map((t) => (
          <li key={t.id} data-tenant={t.name}>
            <Panel>
              <Group justify="space-between" wrap="wrap" gap="sm">
                <Stack gap={4}>
                  <Group gap="xs">
                    <BodyText>{t.name}</BodyText>
                    <StatusBadge status={t.status} />
                  </Group>
                  <BodyText dimmed size="sm">
                    {t.activeModules.length === 0
                      ? 'No modules on'
                      : t.activeModules.map(moduleName).join(', ')}
                  </BodyText>
                  <BodyText dimmed size="sm">{`Created ${when(t.createdAt)}`}</BodyText>
                </Stack>
                <Button
                  variant="secondary"
                  onClick={() => void navigate(`/platform/tenants/${t.id}`)}
                >
                  Open
                </Button>
              </Group>
            </Panel>
          </li>
        ))}
      </Stack>
    </Stack>
  );
}

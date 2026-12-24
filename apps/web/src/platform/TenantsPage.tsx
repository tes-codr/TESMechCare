import { Group, SimpleGrid, Stack } from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, describeError } from '../access/api';
import {
  BodyText,
  Button,
  Notice,
  PageHeader,
  Panel,
  SelectField,
  StatusBadge,
  TextField,
} from '../components';
import { type TenantSummary, V1_MODULE_OPTIONS, when } from './tenants';

// Tenants (TES admin, M1-10): every tenant with its status and modules. Tenant, module and
// status fields only, never a tenant's business data (rule 10). Search and paging on the server
// (M2-7 fix 2), so the list stays quick with many tenants.

const PAGE_SIZE = 25;
const moduleName = (code: string) => V1_MODULE_OPTIONS.find((m) => m.code === code)?.name ?? code;

interface Page {
  items: TenantSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export function TenantsPage() {
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Page | undefined>();
  const [error, setError] = useState<string | undefined>();

  const load = useCallback(async () => {
    const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (search.trim() !== '') query.set('search', search.trim());
    if (status !== '') query.set('status', status);
    try {
      setResult(await api<Page>('GET', `/platform/tenants?${query.toString()}`));
      setError(undefined);
    } catch (caught) {
      setError(describeError(caught));
    }
  }, [search, status, page]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 250);
    return () => clearTimeout(timer);
  }, [load]);

  const first = result ? (result.page - 1) * result.pageSize + 1 : 0;
  const last = result ? Math.min(result.total, result.page * result.pageSize) : 0;
  return (
    <Stack gap="lg" maw={960}>
      <PageHeader
        title="Tenants"
        description="Manufacturers using MachineCare. Open one to change its status, modules or first administrator."
        actions={
          <Button onClick={() => void navigate('/platform/tenants/new')}>Create tenant</Button>
        }
      />
      <Panel>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <TextField
            label="Search"
            name="search"
            type="search"
            placeholder="Name or legal name"
            value={search}
            onChange={(v) => {
              setSearch(v);
              setPage(1);
            }}
          />
          <SelectField
            label="Status"
            name="status"
            value={status}
            onChange={(v) => {
              setStatus(v);
              setPage(1);
            }}
            options={[
              { value: '', label: 'Any' },
              { value: 'active', label: 'Active' },
              { value: 'suspended', label: 'Suspended' },
            ]}
          />
        </SimpleGrid>
      </Panel>
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {result === undefined && error === undefined && <BodyText dimmed>Loading…</BodyText>}
      {result?.items.length === 0 && (
        <Panel>
          <BodyText>
            {search === '' && status === ''
              ? 'No tenants yet. Create the first one.'
              : 'No tenants match. Change the search.'}
          </BodyText>
        </Panel>
      )}
      <Stack gap="sm" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {result?.items.map((t) => (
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
      {result !== undefined && result.total > 0 && (
        <Group justify="space-between">
          <BodyText dimmed size="sm">{`Showing ${first}–${last} of ${result.total}`}</BodyText>
          <Group gap="xs">
            <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              Previous
            </Button>
            <Button
              variant="secondary"
              disabled={last >= result.total}
              onClick={() => setPage(page + 1)}
            >
              Next
            </Button>
          </Group>
        </Group>
      )}
    </Stack>
  );
}

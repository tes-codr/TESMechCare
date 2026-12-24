import { Group, SimpleGrid, Stack } from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, describeError } from '../access/api';
import { useSession } from '../access/session';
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
import { myKind } from '../people/people';
import { ExportButton } from '../imports/ImportPage';
import type { CustomerSummary } from './customers';

// Customers (M2-4): the companies that own or operate your machines, with search and paging on
// the server. A distributor user sees the customers their distributor added and those of the
// machines linked to it.

const PAGE_SIZE = 20;

interface Page {
  items: CustomerSummary[];
  total: number;
  page: number;
  pageSize: number;
}

export function CustomersPage() {
  const { me } = useSession();
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('active');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Page | undefined>();
  const [error, setError] = useState<string | undefined>();

  const load = useCallback(async () => {
    const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (search.trim() !== '') query.set('search', search.trim());
    if (status !== '') query.set('status', status);
    try {
      setResult(await api<Page>('GET', `/customers?${query.toString()}`));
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
    <Stack gap="lg" maw={1000}>
      <PageHeader
        title="Customers"
        description={
          myKind(me) === 'distributor'
            ? 'Customers your distributor added, and those of machines linked to you.'
            : 'The companies that own or operate your machines, with their sites and contacts.'
        }
        actions={
          <Group gap="xs">
            <ExportButton kind="customers" />
            {me.permissions.includes('customers.manage') && (
              <Button onClick={() => void navigate('/customers/new')}>Add customer</Button>
            )}
          </Group>
        }
      />
      <Panel>
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <TextField
            label="Search"
            name="search"
            type="search"
            placeholder="Name, GSTIN, site or city"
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
              { value: 'active', label: 'Active' },
              { value: 'inactive', label: 'Inactive' },
              { value: '', label: 'Any' },
            ]}
          />
        </SimpleGrid>
      </Panel>
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {result === undefined && error === undefined && <BodyText dimmed>Loading…</BodyText>}
      {result?.items.length === 0 && (
        <Panel>
          <BodyText>No customers match. Change the search, or add one.</BodyText>
        </Panel>
      )}
      <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {result?.items.map((c) => (
          <li key={c.id} data-customer={c.legal_name}>
            <Panel>
              <Group justify="space-between" wrap="wrap" gap="sm">
                <Stack gap={2}>
                  <Group gap="xs">
                    <BodyText>{c.display_name}</BodyText>
                    {c.status !== 'active' && <StatusBadge status={c.status} />}
                  </Group>
                  <BodyText dimmed size="sm">
                    {[
                      c.legal_name !== c.display_name ? c.legal_name : null,
                      c.tax_id ? `GSTIN ${c.tax_id}` : null,
                      c.city,
                      `${c.sites} ${c.sites === 1 ? 'site' : 'sites'}`,
                      c.created_by_distributor ? `Added by ${c.created_by_distributor}` : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </BodyText>
                </Stack>
                <Button variant="secondary" onClick={() => void navigate(`/customers/${c.id}`)}>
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

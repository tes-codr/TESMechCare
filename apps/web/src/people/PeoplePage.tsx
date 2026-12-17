import { Group, SimpleGrid, Stack } from '@mantine/core';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, describeError } from '../access/api';
import { ROLE_LABEL, assignableRoles } from '../access/roles';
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
import { type Distributor, type PeoplePage as Page, STATE_OPTIONS, myKind } from './people';

// People (M1-11 rule 2): everyone in the organisation, or for a distributor admin everyone in
// their distributor, with one clear state each. Search, filters and paging run on the server.

const PAGE_SIZE = 20;

export function PeoplePage() {
  const { me } = useSession();
  const navigate = useNavigate();
  const isStaff = myKind(me) === 'staff';
  const [search, setSearch] = useState('');
  const [state, setState] = useState('');
  const [role, setRole] = useState('');
  const [distributorId, setDistributorId] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Page | undefined>();
  const [distributors, setDistributors] = useState<Distributor[]>([]);
  const [error, setError] = useState<string | undefined>();

  const load = useCallback(async () => {
    const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (search.trim() !== '') query.set('search', search.trim());
    if (state !== '') query.set('state', state);
    if (role !== '') query.set('role', role);
    if (distributorId !== '') query.set('distributorId', distributorId);
    try {
      setResult(await api<Page>('GET', `/memberships?${query.toString()}`));
      setError(undefined);
    } catch (caught) {
      setError(describeError(caught));
    }
  }, [search, state, role, distributorId, page]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 250);
    return () => clearTimeout(timer);
  }, [load]);

  useEffect(() => {
    if (!me.permissions.includes('distributors.view')) return;
    api<Distributor[]>('GET', '/distributors')
      .then(setDistributors)
      .catch(() => undefined);
  }, [me.permissions]);

  const filter = (set: (v: string) => void) => (value: string) => {
    set(value);
    setPage(1);
  };
  const roles = isStaff ? Object.keys(ROLE_LABEL) : assignableRoles(me.permissions);
  const first = result ? (result.page - 1) * result.pageSize + 1 : 0;
  const last = result ? Math.min(result.total, result.page * result.pageSize) : 0;

  return (
    <Stack gap="lg" maw={1000}>
      <PageHeader
        title="People"
        description={
          isStaff
            ? 'Everyone in your organisation and their distributors. Open a person to change their details, roles or access.'
            : 'Everyone in your distributor. Open a person to change their details, roles or access.'
        }
        {...(me.permissions.includes('memberships.invite') && {
          actions: <Button onClick={() => void navigate('/people/new')}>Add person</Button>,
        })}
      />
      <Panel>
        <SimpleGrid cols={{ base: 1, sm: 2, md: isStaff ? 4 : 3 }}>
          <TextField
            label="Search"
            name="search"
            type="search"
            placeholder="Name or email"
            value={search}
            onChange={filter(setSearch)}
          />
          <SelectField
            label="State"
            name="state"
            value={state}
            onChange={filter(setState)}
            options={STATE_OPTIONS}
          />
          <SelectField
            label="Role"
            name="role"
            value={role}
            onChange={filter(setRole)}
            options={[
              { value: '', label: 'Any role' },
              ...roles.map((r) => ({ value: r, label: ROLE_LABEL[r] ?? r })),
            ]}
          />
          {isStaff && distributors.length > 0 && (
            <SelectField
              label="Distributor"
              name="distributorId"
              value={distributorId}
              onChange={filter(setDistributorId)}
              options={[
                { value: '', label: 'Any' },
                ...distributors.map((d) => ({ value: d.id, label: d.name })),
              ]}
            />
          )}
        </SimpleGrid>
      </Panel>
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {result === undefined && error === undefined && <BodyText dimmed>Loading…</BodyText>}
      {result?.items.length === 0 && (
        <Panel>
          <BodyText>No one matches. Change the search or filters.</BodyText>
        </Panel>
      )}
      <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {result?.items.map((p) => (
          <li key={p.id} data-person={p.contactEmail}>
            <Panel>
              <Group justify="space-between" wrap="wrap" gap="sm">
                <Stack gap={2}>
                  <Group gap="xs">
                    <BodyText>{p.displayName}</BodyText>
                    <StatusBadge status={p.state} />
                  </Group>
                  <BodyText dimmed size="sm">
                    {[
                      p.contactEmail,
                      p.roles.map((r) => ROLE_LABEL[r] ?? r).join(', '),
                      p.distributor?.name,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </BodyText>
                </Stack>
                <Button variant="secondary" onClick={() => void navigate(`/people/${p.id}`)}>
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

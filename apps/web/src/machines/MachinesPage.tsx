import { Group, Stack } from '@mantine/core';
import { MACHINE_STATUS_FILTERS } from '@machinecare/shared';
import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { api, describeError } from '../access/api';
import { useSession } from '../access/session';
import {
  Button,
  Card,
  CheckboxField,
  type DataColumn,
  DataTable,
  type FilterChip,
  Notice,
  PageHeader,
  SelectField,
  StatusBadge,
  TextField,
} from '../components';
import { myKind } from '../people/people';
import { ExportButton } from '../imports/ImportPage';
import { printSheet } from './QrPages';
import { type MachinesPage as Page, STATUS_FILTER_LABEL, serialText, statusOf } from './machines';

type Item = Page['items'][number];

// Machines (M2-6): search by serial, customer or model, filter by status, with paging on the
// server. Distributor users see the machines linked to their distributor; engineers see the
// machines on their assigned work, which arrives with work orders. With `approvals`, the list
// of machines registered by distributors that wait for the tenant's approval.

const PAGE_SIZE = 20;

export function MachinesPage({ approvals = false }: { approvals?: boolean }) {
  const { me } = useSession();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const customerId = params.get('customerId') ?? '';
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<Page | undefined>();
  const [waiting, setWaiting] = useState(0);
  const [error, setError] = useState<string | undefined>();
  const can = (p: string) => me.permissions.includes(p);
  const browses = can('machines.browse');
  // Choosing machines for a sheet of labels (M2-9).
  const [choosing, setChoosing] = useState(false);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [printing, setPrinting] = useState(false);

  const load = useCallback(async () => {
    const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE) });
    if (search.trim() !== '') query.set('search', search.trim());
    const wanted = approvals ? 'pending' : status;
    if (wanted !== '') query.set('status', wanted);
    if (customerId !== '') query.set('customerId', customerId);
    try {
      setResult(await api<Page>('GET', `/machines?${query.toString()}`));
      setError(undefined);
    } catch (caught) {
      setError(describeError(caught));
    }
  }, [search, status, page, approvals, customerId]);

  useEffect(() => {
    const timer = setTimeout(() => void load(), 250);
    return () => clearTimeout(timer);
  }, [load]);

  // Approvers see how many machines wait for them, with the way to them.
  const [toReview, setToReview] = useState(0);
  const transfers = can('machines.transfer');
  // Staff who schedule ownership changes see those the job cancelled for review (M2-7).
  useEffect(() => {
    if (approvals || !transfers) return;
    api<Page>('GET', '/ownership-changes?status=needs_review&pageSize=1')
      .then((r) => setToReview(r.total))
      .catch(() => setToReview(0));
  }, [approvals, transfers]);
  const approver = can('machines.approve');
  useEffect(() => {
    if (approvals || !approver) return;
    api<Page>('GET', '/machines?status=pending&pageSize=1')
      .then((r) => setWaiting(r.total))
      .catch(() => setWaiting(0));
  }, [approvals, approver]);

  const columns: DataColumn<Item>[] = [
    {
      key: 'serial',
      header: 'Serial number',
      render: (m) => <span className="mc-cell-primary">{serialText(m)}</span>,
      sortValue: (m) => serialText(m),
    },
    {
      key: 'status',
      header: 'Status',
      render: (m) => <StatusBadge status={statusOf(m)} />,
      sortValue: (m) => statusOf(m),
    },
    {
      key: 'model',
      header: 'Model',
      render: (m) => (
        <>
          {m.model}
          <span className="mc-cell-secondary">{m.manufacturer}</span>
        </>
      ),
      sortValue: (m) => m.model,
    },
    {
      key: 'customer',
      header: 'Customer',
      render: (m) => (
        <>
          {m.owner}
          {m.operator && <span className="mc-cell-secondary">{`Operated by ${m.operator}`}</span>}
        </>
      ),
      sortValue: (m) => m.owner,
    },
    { key: 'site', header: 'Site', render: (m) => m.site, sortValue: (m) => m.site },
  ];
  const filters: FilterChip[] = [
    ...(status !== '' && !approvals
      ? [
          {
            label: `Status: ${STATUS_FILTER_LABEL[status] ?? status}`,
            onRemove: () => {
              setStatus('');
              setPage(1);
            },
          },
        ]
      : []),
    ...(customerId !== ''
      ? [
          {
            label: 'One customer’s machines',
            onRemove: () => {
              params.delete('customerId');
              setParams(params);
            },
          },
        ]
      : []),
  ];
  const description = approvals
    ? 'Machines registered by distributors. Open one to check it, then approve it or reject it with a reason.'
    : !browses
      ? 'Machines on your assigned work appear here. Work orders arrive in a later release.'
      : myKind(me) === 'distributor'
        ? 'Machines your distributor services. Machines you register wait for the manufacturer’s approval.'
        : 'Every machine your company sold or services, with its owner and site.';
  return (
    <Stack gap="lg">
      <PageHeader
        title={approvals ? 'Machines waiting for approval' : 'Machines'}
        description={description}
        {...(!approvals &&
          can('machines.manage') && {
            actions: (
              <Group gap="xs">
                {myKind(me) !== 'distributor' && (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      setChoosing((on) => !on);
                      setChosen(new Set());
                    }}
                  >
                    {choosing ? 'Stop choosing' : 'Print labels'}
                  </Button>
                )}
                <ExportButton kind="machines" />
                <Button onClick={() => void navigate('/machines/new')}>Register machine</Button>
              </Group>
            ),
          })}
      />
      {waiting > 0 && (
        <Notice tone="warning">
          <Group justify="space-between" wrap="wrap" gap="xs">
            <span>{`${waiting} ${waiting === 1 ? 'machine waits' : 'machines wait'} for your approval.`}</span>
            <Button variant="secondary" onClick={() => void navigate('/machines/approvals')}>
              Review
            </Button>
          </Group>
        </Notice>
      )}
      {toReview > 0 && (
        <Notice tone="warning">
          <Group justify="space-between" wrap="wrap" gap="xs">
            <span>{`${toReview} scheduled ownership ${toReview === 1 ? 'change' : 'changes'} could not apply and ${toReview === 1 ? 'needs' : 'need'} review.`}</span>
            <Button
              variant="secondary"
              onClick={() => void navigate('/machines/changes-to-review')}
            >
              Review changes
            </Button>
          </Group>
        </Notice>
      )}
      {choosing && (
        <Notice tone="info">
          <Group justify="space-between" wrap="wrap" gap="xs">
            <span>
              {`Choose machines for an A4 sheet of 3 × 8 labels. Machines that already have a label are left out; replace a label from its machine. ${chosen.size} chosen.`}
            </span>
            <Button
              disabled={chosen.size === 0}
              loading={printing}
              onClick={() => {
                setPrinting(true);
                printSheet([...chosen], navigate)
                  .catch((caught: unknown) => setError(describeError(caught)))
                  .finally(() => setPrinting(false));
              }}
            >
              {`Print labels for ${chosen.size}`}
            </Button>
          </Group>
        </Notice>
      )}
      <Card padding="sm">
        <div className="mc-toolbar">
          <div className="mc-toolbar-grow">
            <TextField
              label="Search"
              name="search"
              type="search"
              placeholder="Serial number, customer or model"
              value={search}
              onChange={(v) => {
                setSearch(v);
                setPage(1);
              }}
            />
          </div>
          {!approvals && (
            <div>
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
                  ...MACHINE_STATUS_FILTERS.map((s) => ({
                    value: s,
                    label: STATUS_FILTER_LABEL[s] ?? s,
                  })),
                ]}
              />
            </div>
          )}
        </div>
      </Card>
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      <DataTable
        caption={approvals ? 'Machines waiting for approval' : 'Machines'}
        columns={columns}
        rows={error !== undefined && result === undefined ? [] : result?.items}
        rowKey={(m) => m.id}
        rowAttributes={(m) => ({ 'data-machine': m.serial ?? m.id })}
        rowActions={(m) => (
          <>
            {choosing && m.approvalStatus === 'approved' && (
              <CheckboxField
                label="Choose"
                name={`choose-${m.id}`}
                checked={chosen.has(m.id)}
                onChange={(on) =>
                  setChosen((all) => {
                    const next = new Set(all);
                    if (on) next.add(m.id);
                    else next.delete(m.id);
                    return next;
                  })
                }
              />
            )}
            <Button variant="secondary" onClick={() => void navigate(`/machines/${m.id}`)}>
              Open
            </Button>
          </>
        )}
        filters={filters}
        {...(result !== undefined && {
          paging: {
            page: result.page,
            pageSize: result.pageSize,
            total: result.total,
            onPage: setPage,
          },
        })}
        empty={
          approvals
            ? 'No machines wait for approval.'
            : browses
              ? 'No machines match. Change the search, or register one.'
              : 'No machines are assigned to you yet.'
        }
      />
    </Stack>
  );
}

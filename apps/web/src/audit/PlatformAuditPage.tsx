import { Group, Stack } from '@mantine/core';
import { type FormEvent, useEffect, useState } from 'react';
import { api, describeError } from '../access/api';
import {
  Button,
  Notice,
  PageHeader,
  Panel,
  SelectField,
  TextAreaField,
  TextField,
} from '../components';
import type { TenantSummary } from '../platform/tenants';
import { AuditList, type AuditPage, NO_FILTERS, filterQuery } from './AuditList';

type TenantAudit = AuditPage & { tenant: { name: string }; truncated: boolean };

// Platform audit (TES admin, M1-12 rule 15): TES admin work and sign-in events. Reading one
// organisation's own audit log needs a reason; the read is recorded in that organisation's
// log, where its administrator sees it, also when nothing is found.

function TenantRead() {
  const [tenants, setTenants] = useState<TenantSummary[]>([]);
  const [tenantId, setTenantId] = useState('');
  const [reason, setReason] = useState('');
  const [errors, setErrors] = useState<{ tenant?: string; reason?: string }>({});
  const [reading, setReading] = useState<{ tenantId: string; reason: string } | undefined>();
  const [filters, setFilters] = useState(NO_FILTERS);
  const [page, setPage] = useState<TenantAudit | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const [find, setFind] = useState('');
  // The first 100 matches by name; the search narrows them (the list is paged, M2-7 fix 2).
  useEffect(() => {
    const query = new URLSearchParams({ pageSize: '100' });
    if (find.trim() !== '') query.set('search', find.trim());
    const timer = setTimeout(() => {
      api<{ items: TenantSummary[] }>('GET', `/platform/tenants?${query.toString()}`)
        .then((r) => setTenants(r.items))
        .catch(() => undefined);
    }, 250);
    return () => clearTimeout(timer);
  }, [find]);

  useEffect(() => {
    if (!reading) return;
    setBusy(true);
    api<TenantAudit>('POST', `/platform/tenants/${reading.tenantId}/audit`, {
      reason: reading.reason,
      ...filterQuery(filters),
    })
      .then((p) => {
        setPage(p);
        setError(undefined);
      })
      .catch((caught: unknown) => setError(describeError(caught)))
      .finally(() => setBusy(false));
  }, [reading, filters]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const found = {
      ...(tenantId === '' && { tenant: 'Choose the organisation' }),
      ...(reason.trim().length < 3 && { reason: 'Give a reason, such as the support case number' }),
    };
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    setFilters(NO_FILTERS);
    setReading({ tenantId, reason: reason.trim() });
  }

  return (
    <Stack gap="md">
      <Panel
        title="Read an organisation’s audit log"
        description="Only for support. Your reason is kept, and the organisation’s administrator sees that you read their log, even if nothing is found."
      >
        <form onSubmit={submit} noValidate aria-label="Read an organisation's audit log">
          <Stack gap="md">
            <TextField
              label="Find organisation"
              name="findTenant"
              type="search"
              value={find}
              onChange={setFind}
            />
            <SelectField
              label="Organisation"
              name="tenantId"
              value={tenantId}
              onChange={setTenantId}
              required
              options={[
                { value: '', label: 'Choose…' },
                ...tenants.map((t) => ({ value: t.id, label: t.name })),
              ]}
              {...(errors.tenant !== undefined && { error: errors.tenant })}
            />
            <TextAreaField
              label="Reason"
              name="reason"
              value={reason}
              onChange={setReason}
              required
              {...(errors.reason !== undefined && { error: errors.reason })}
            />
            <Group justify="flex-end">
              <Button type="submit" loading={busy}>
                Read audit log
              </Button>
            </Group>
          </Stack>
        </form>
      </Panel>
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {reading !== undefined && page !== undefined && (
        <Stack gap="sm">
          <Notice tone="info">{`${page.tenant.name}: this read was recorded in its audit log with your reason.`}</Notice>
          {page.truncated && (
            <Notice tone="warning">
              Showing the latest 1000 entries. Older entries are not included in this read.
            </Notice>
          )}
          <AuditList page={page} filters={filters} onFilters={setFilters} />
        </Stack>
      )}
    </Stack>
  );
}

export function PlatformAuditPage() {
  const [tab, setTab] = useState<'platform' | 'tenant'>('platform');
  const [filters, setFilters] = useState(NO_FILTERS);
  const [page, setPage] = useState<AuditPage | undefined>();
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    if (tab !== 'platform') return;
    const query = new URLSearchParams(
      Object.entries(filterQuery(filters)).map(([k, v]) => [k, String(v)]),
    );
    api<AuditPage>('GET', `/platform/audit?${query.toString()}`)
      .then((p) => {
        setPage(p);
        setError(undefined);
      })
      .catch((caught: unknown) => setError(describeError(caught)));
  }, [filters, tab]);

  return (
    <Stack gap="lg" maw={960}>
      <PageHeader
        title="Platform audit"
        description="TES admin work and sign-in events. Entries cannot be changed or removed."
        actions={
          <Group gap="xs">
            <Button
              variant={tab === 'platform' ? 'primary' : 'secondary'}
              onClick={() => setTab('platform')}
            >
              Platform log
            </Button>
            <Button
              variant={tab === 'tenant' ? 'primary' : 'secondary'}
              onClick={() => setTab('tenant')}
            >
              An organisation’s log
            </Button>
          </Group>
        }
      />
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {tab === 'platform' ? (
        <AuditList page={page} filters={filters} onFilters={setFilters} showTenant />
      ) : (
        <TenantRead />
      )}
    </Stack>
  );
}

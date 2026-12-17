import { Stack } from '@mantine/core';
import { useEffect, useState } from 'react';
import { api, describeError } from '../access/api';
import { Notice, PageHeader } from '../components';
import { AuditList, type AuditPage, NO_FILTERS, filterQuery } from './AuditList';

// Audit log (tenant admin, M1-12 rules 13 and 14): what happened in this organisation, who did
// it and when. Entries cannot be changed or removed. When TES reads this log, that read appears
// here too, with TES's reason (rule 15).

export function AuditLogPage() {
  const [filters, setFilters] = useState(NO_FILTERS);
  const [page, setPage] = useState<AuditPage | undefined>();
  const [error, setError] = useState<string | undefined>();

  useEffect(() => {
    const query = new URLSearchParams(
      Object.entries(filterQuery(filters)).map(([k, v]) => [k, String(v)]),
    );
    api<AuditPage>('GET', `/audit?${query.toString()}`)
      .then((p) => {
        setPage(p);
        setError(undefined);
      })
      .catch((caught: unknown) => setError(describeError(caught)));
  }, [filters]);

  return (
    <Stack gap="lg" maw={960}>
      <PageHeader
        title="Audit log"
        description="Every change to people, access and settings in your organisation, and every time TES read this log. Entries cannot be changed or removed."
      />
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      <AuditList page={page} filters={filters} onFilters={setFilters} />
    </Stack>
  );
}

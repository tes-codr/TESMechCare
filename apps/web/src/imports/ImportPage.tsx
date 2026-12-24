import { Group, SimpleGrid, Stack } from '@mantine/core';
import { IMPORT_ERROR_CODES, type ImportKind } from '@machinecare/shared';
import { type FormEvent, useState } from 'react';
import { api, describeError } from '../access/api';
import { useSession } from '../access/session';
import { BodyText, Button, FileField, Notice, PageHeader, Panel, SelectField } from '../components';
import { uploadFile } from '../files/upload';

// Import (M2-10): upload a CSV file, check it (a dry run that changes nothing), read the errors
// by row and column, then commit it once. The same columns come out of the Export buttons on the
// Customers and Machines pages, so an exported file can be corrected and imported again.

interface Batch {
  id: string;
  kind: ImportKind;
  status: 'validating' | 'dry_run_ready' | 'committing' | 'committed' | 'failed';
  rowCount: number;
  errorCount: number;
  counts: { create: number; update: number; unchanged: number };
  warnings: string[];
  failedReason: string | null;
  version: number;
  errors: { row: number; field: string | null; code: string; message: string }[];
}

const KIND_LABEL: Record<ImportKind, string> = { customers: 'Customers', machines: 'Machines' };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function ImportPage() {
  const { me } = useSession();
  const kinds = (['customers', 'machines'] as const).filter((k) =>
    me.permissions.includes(k === 'customers' ? 'customers.manage' : 'machines.manage'),
  );
  const [kind, setKind] = useState<ImportKind>(kinds[0] ?? 'machines');
  const [file, setFile] = useState<File | undefined>();
  const [fileKey, setFileKey] = useState(0);
  const [batch, setBatch] = useState<Batch | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [fileError, setFileError] = useState<string | undefined>();
  const [busy, setBusy] = useState<'check' | 'commit' | undefined>();
  const [committed, setCommitted] = useState<Batch['counts'] | undefined>();

  async function check(event: FormEvent) {
    event.preventDefault();
    if (file === undefined) {
      setFileError('Choose the CSV file');
      return;
    }
    setFileError(undefined);
    setError(undefined);
    setBatch(undefined);
    setCommitted(undefined);
    setBusy('check');
    try {
      const fileId = await uploadFile(file);
      const id = crypto.randomUUID();
      await api('POST', `/imports/${kind}`, { id, fileId });
      // The check runs in the background; it takes seconds even for thousands of rows.
      for (let i = 0; i < 120; i += 1) {
        const found = await api<Batch>('GET', `/imports/${id}`);
        if (found.status !== 'validating') {
          setBatch(found);
          break;
        }
        await wait(1000);
      }
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(undefined);
    }
  }

  async function commit() {
    if (batch === undefined) return;
    setBusy('commit');
    setError(undefined);
    try {
      const result = await api<{ counts: Batch['counts'] }>('POST', `/imports/${batch.id}/commit`, {
        version: batch.version,
      });
      setCommitted(result.counts);
      setBatch(undefined);
      setFile(undefined);
      setFileKey((k) => k + 1);
    } catch (caught) {
      setError(describeError(caught));
      setBatch(await api<Batch>('GET', `/imports/${batch.id}`).catch(() => batch));
    } finally {
      setBusy(undefined);
    }
  }

  const ready = batch?.status === 'dry_run_ready' && batch.errorCount === 0;
  return (
    <Stack gap="lg" maw={1000}>
      <PageHeader
        title="Import"
        description="Add or update customers and machines from a CSV file. First MachineCare checks the file and changes nothing; you commit it when it has no errors. Import customers before their machines."
      />
      {committed !== undefined && (
        <Notice tone="success">
          {`Imported: ${committed.create} added, ${committed.update} updated, ${committed.unchanged} unchanged.`}
        </Notice>
      )}
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      <Panel title="1. Check a file">
        <form onSubmit={(event) => void check(event)} noValidate aria-label="Check a file">
          <Stack gap="sm">
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <SelectField
                label="What the file holds"
                name="kind"
                value={kind}
                onChange={(v) => setKind(v as ImportKind)}
                options={kinds.map((k) => ({ value: k, label: KIND_LABEL[k] }))}
              />
              <FileField
                key={fileKey}
                label="CSV file"
                name="importFile"
                accept=".csv,text/csv"
                description="UTF-8, comma separated, the first row the column names; at most 5,000 rows"
                onChange={setFile}
                {...(fileError !== undefined && { error: fileError })}
              />
            </SimpleGrid>
            <Group justify="flex-end">
              <Button type="submit" loading={busy === 'check'}>
                Check file
              </Button>
            </Group>
          </Stack>
        </form>
      </Panel>

      {batch !== undefined && (
        <Panel title="2. Result of the check" description="Nothing has been changed yet.">
          <Stack gap="sm" data-batch={batch.status}>
            {batch.status === 'failed' ? (
              <Notice tone="error">{batch.failedReason ?? 'The file could not be checked.'}</Notice>
            ) : (
              <BodyText>
                {`${batch.rowCount} rows: ${batch.counts.create} to add, ${batch.counts.update} to update, ${batch.counts.unchanged} unchanged, ${batch.errorCount} ${batch.errorCount === 1 ? 'error' : 'errors'}.`}
              </BodyText>
            )}
            {batch.warnings.map((w) => (
              <Notice key={w} tone="warning">
                {w}
              </Notice>
            ))}
            {batch.errors.length > 0 && (
              <>
                <BodyText>Fix these in the file, then check it again:</BodyText>
                <Stack gap={4} component="ul" style={{ paddingLeft: '1.2rem', margin: 0 }}>
                  {batch.errors.map((e, i) => (
                    <li key={`${e.row}-${e.field ?? ''}-${i}`} data-import-error={e.code}>
                      <BodyText size="sm">
                        {`Row ${e.row}${e.field ? `, ${e.field}` : ''}: ${e.message}`}
                        {e.message !==
                          IMPORT_ERROR_CODES[e.code as keyof typeof IMPORT_ERROR_CODES] &&
                        IMPORT_ERROR_CODES[e.code as keyof typeof IMPORT_ERROR_CODES]
                          ? ` (${IMPORT_ERROR_CODES[e.code as keyof typeof IMPORT_ERROR_CODES]})`
                          : ''}
                      </BodyText>
                    </li>
                  ))}
                </Stack>
                <Group>
                  <Button
                    variant="secondary"
                    onClick={() =>
                      (window.location.href = `/api/v1/imports/${batch.id}/errors.csv`)
                    }
                  >
                    Download the errors (CSV)
                  </Button>
                </Group>
              </>
            )}
            {batch.status === 'dry_run_ready' && (
              <Group justify="flex-end">
                <Button disabled={!ready} loading={busy === 'commit'} onClick={() => void commit()}>
                  {ready
                    ? `Commit ${batch.counts.create + batch.counts.update} changes`
                    : 'Fix the errors first'}
                </Button>
              </Group>
            )}
          </Stack>
        </Panel>
      )}
    </Stack>
  );
}

/** Export buttons for the Customers and Machines pages: a CSV of what you may see. */
export function ExportButton({ kind }: { kind: ImportKind }) {
  return (
    <Button
      variant="secondary"
      onClick={() => (window.location.href = `/api/v1/exports/${kind}.csv`)}
    >
      Export CSV
    </Button>
  );
}

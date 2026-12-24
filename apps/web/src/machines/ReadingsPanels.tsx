import { Group, SimpleGrid, Stack } from '@mantine/core';
import { newReadingSchema, readingReviewSchema } from '@machinecare/shared';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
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
import type { ReadingParameter } from '../catalogue/catalogue';
import { nowInZone, zonedToIso } from '../forms/time';
import { check } from '../forms/validate';
import type { MachineDetail } from './machines';

// Readings and the machine timeline (M2-8). Staff record readings (engineers from M3, with
// their work orders); an operating-hours reading lower than an earlier one, or higher than a
// later one, waits for review by someone else. The timeline is every recorded event, newest
// first, in your company's time zone.

export interface Reading {
  id: string;
  machineId: string;
  serial: string | null;
  parameter: string;
  value: number;
  unit: string;
  observedAt: string;
  recordedAt: string;
  recordedBy: string | null;
  recordedByMe: boolean;
  status: 'accepted' | 'pending_review' | 'rejected';
  reviewNote: string | null;
  reviewedBy: string | null;
  version: number;
}

interface Paged<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  /** The company's time zone: times are shown in it. */
  timeZone: string;
}

interface TimelineEntry {
  id: string;
  kind: string;
  summary: string;
  observedAt: string;
  actor: string;
}

/** Plain words for timeline kinds; an unknown kind is shown as it is. */
export const KIND_LABEL: Record<string, string> = {
  'machine.registered': 'Registered',
  'machine.approved': 'Approved',
  'machine.rejected': 'Rejected',
  'machine.resubmitted': 'Sent again for approval',
  'machine.document_added': 'Document added',
  'machine.relocated': 'Moved to another site',
  'machine.transferred': 'Owner changed',
  'machine.operator_changed': 'Operator changed',
  'machine.payer_changed': 'Paying customer changed',
  'machine.distributor_changed': 'Distributor changed',
  'machine.transfer_scheduled': 'Change scheduled',
  'machine.transfer_cancelled': 'Scheduled change cancelled',
  'machine.transfer_needs_review': 'Scheduled change needs review',
  'machine.replaced': 'Replaced',
  'machine.replaces': 'Replacement',
  'machine.retired': 'Retired',
  'machine.qr_issued': 'Label issued',
  'machine.qr_replaced': 'Label replaced',
  'machine.qr_removed': 'Label removed',
  'reading.recorded': 'Reading recorded',
  'reading.accepted': 'Reading accepted',
  'reading.rejected': 'Reading rejected',
};

const number = (v: number) => v.toLocaleString('en-IN', { maximumFractionDigits: 3 });
const at = (iso: string, timeZone?: string) =>
  new Date(iso).toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    ...(timeZone !== undefined && { timeZone }),
  });

// --- readings on the machine passport ----------------------------------------------------------

export function ReadingsPanel({
  machine: m,
  onRecorded,
}: {
  machine: MachineDetail;
  /** Called after a reading is saved, so the timeline shows it. */
  onRecorded: () => void;
}) {
  const { me } = useSession();
  const canRecord =
    me.permissions.includes('readings.record') &&
    m.approvalStatus === 'approved' &&
    m.lifecycleStatus !== 'retired' &&
    m.lifecycleStatus !== 'replaced';
  const [parameters, setParameters] = useState<ReadingParameter[]>([]);
  const [readings, setReadings] = useState<Paged<Reading> | undefined>();
  const [parameterId, setParameterId] = useState('');
  const [value, setValue] = useState('');
  // Typed in the company's time zone (shown next to the field), not the device's.
  const [observed, setObserved] = useState('');
  const [id, setId] = useState(() => crypto.randomUUID());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string }>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setReadings(
      await api<Paged<Reading>>('GET', `/machines/${m.id}/readings?pageSize=10`).catch(
        () => undefined,
      ),
    );
  }, [m.id]);
  useEffect(() => {
    void load();
  }, [load]);
  const timeZone = readings?.timeZone;
  useEffect(() => {
    if (timeZone !== undefined) setObserved((current) => current || nowInZone(timeZone));
  }, [timeZone]);
  useEffect(() => {
    if (!canRecord) return;
    api<ReadingParameter[]>('GET', '/reading-parameters')
      .then((all) => {
        // The model's own readings and those of every model; operating hours first.
        const usable = all.filter(
          (p) => p.active && (p.model_id === null || p.model_id === m.model.id),
        );
        setParameters(usable);
        setParameterId((current) => current || (usable[0]?.id ?? ''));
      })
      .catch(() => setParameters([]));
  }, [canRecord, m.model.id]);

  const parameter = parameters.find((p) => p.id === parameterId);

  async function record(event: FormEvent) {
    event.preventDefault();
    const body = {
      id,
      parameterId,
      value: value.trim() === '' ? Number.NaN : Number(value),
      unit: parameter?.unit ?? '',
      observedAt: zonedToIso(observed, timeZone ?? 'Asia/Kolkata'),
    };
    const checked = check(newReadingSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    setMessage(undefined);
    if (!checked.ok) return;
    setBusy(true);
    try {
      const saved = await api<{ status: string }>('POST', `/machines/${m.id}/readings`, body);
      setMessage({
        tone: 'success',
        text:
          saved.status === 'pending_review'
            ? 'Reading saved. It does not follow the earlier readings, so someone else reviews it before it is used.'
            : 'Reading saved.',
      });
      setValue('');
      setObserved(nowInZone(timeZone ?? 'Asia/Kolkata'));
      setId(crypto.randomUUID());
      await load();
      onRecorded();
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Readings"
      description="Operating hours and other readings. Only accepted readings are used for maintenance."
    >
      <Stack gap="sm">
        {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
        {canRecord && (
          <form onSubmit={(event) => void record(event)} noValidate aria-label="Record a reading">
            <SimpleGrid cols={{ base: 1, sm: 4 }}>
              <SelectField
                label="Reading"
                name="parameterId"
                value={parameterId}
                onChange={setParameterId}
                options={parameters.map((p) => ({ value: p.id, label: p.name }))}
                {...(errors['parameterId'] !== undefined && { error: errors['parameterId'] })}
              />
              <TextField
                label={parameter ? `Value (${parameter.unit})` : 'Value'}
                name="value"
                value={value}
                onChange={setValue}
                {...(errors['value'] !== undefined && { error: errors['value'] })}
              />
              <TextField
                label="Read at"
                name="observedAt"
                {...(timeZone !== undefined && { description: `Time in ${timeZone}` })}
                type="datetime-local"
                value={observed}
                onChange={setObserved}
                {...(errors['observedAt'] !== undefined && { error: errors['observedAt'] })}
              />
              <Group align="flex-end">
                <Button type="submit" loading={busy}>
                  Save reading
                </Button>
              </Group>
            </SimpleGrid>
          </form>
        )}
        {readings?.items.length === 0 && <BodyText dimmed>No readings yet.</BodyText>}
        <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {readings?.items.map((r) => (
            <Group
              key={r.id}
              component="li"
              justify="space-between"
              wrap="wrap"
              gap="xs"
              data-reading={`${r.value}`}
            >
              <Stack gap={0}>
                <BodyText>{`${r.parameter}: ${number(r.value)} ${r.unit}`}</BodyText>
                <BodyText dimmed size="sm">
                  {[
                    `Read ${at(r.observedAt, readings.timeZone)}`,
                    r.recordedBy ? `by ${r.recordedBy}` : null,
                    r.reviewNote ? `Review: ${r.reviewNote}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </BodyText>
              </Stack>
              <StatusBadge status={r.status} />
            </Group>
          ))}
        </Stack>
      </Stack>
    </Panel>
  );
}

// --- timeline on the machine passport ----------------------------------------------------------

const PAGE = 10;

export function TimelinePanel({ machineId, reloadKey }: { machineId: string; reloadKey: number }) {
  const [kind, setKind] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(1);
  const [result, setResult] = useState<(Paged<TimelineEntry> & { kinds: string[] }) | undefined>();
  const [error, setError] = useState<string | undefined>();

  const load = useCallback(async () => {
    const query = new URLSearchParams({ page: String(page), pageSize: String(PAGE) });
    if (kind !== '') query.set('kind', kind);
    if (from !== '') query.set('from', from);
    if (to !== '') query.set('to', to);
    try {
      setResult(await api('GET', `/machines/${machineId}/timeline?${query.toString()}`));
      setError(undefined);
    } catch (caught) {
      setError(describeError(caught));
    }
  }, [machineId, kind, from, to, page]);
  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const last = result ? Math.min(result.total, result.page * result.pageSize) : 0;
  return (
    <Panel
      title="Timeline"
      description={`Everything recorded about this machine, newest first.${result ? ` Times in ${result.timeZone}.` : ''}`}
    >
      <Stack gap="sm">
        <SimpleGrid cols={{ base: 1, sm: 3 }}>
          <SelectField
            label="What"
            name="kind"
            value={kind}
            onChange={(v) => {
              setKind(v);
              setPage(1);
            }}
            options={[
              { value: '', label: 'Everything' },
              ...(result?.kinds ?? []).map((k) => ({ value: k, label: KIND_LABEL[k] ?? k })),
            ]}
          />
          <TextField
            label="From"
            name="from"
            type="date"
            value={from}
            onChange={(v) => {
              setFrom(v);
              setPage(1);
            }}
          />
          <TextField
            label="To"
            name="to"
            type="date"
            value={to}
            onChange={(v) => {
              setTo(v);
              setPage(1);
            }}
          />
        </SimpleGrid>
        {error !== undefined && <Notice tone="error">{error}</Notice>}
        {result?.items.length === 0 && (
          <BodyText dimmed>Nothing recorded for these choices.</BodyText>
        )}
        <Stack gap="xs" component="ol" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {result?.items.map((e) => (
            <Stack key={e.id} gap={0} component="li" data-event={e.kind}>
              <BodyText>{e.summary}</BodyText>
              <BodyText dimmed size="sm">
                {`${KIND_LABEL[e.kind] ?? e.kind} · ${at(e.observedAt, result.timeZone)} · ${e.actor}`}
              </BodyText>
            </Stack>
          ))}
        </Stack>
        {result !== undefined && result.total > result.pageSize && (
          <Group justify="space-between">
            <BodyText
              dimmed
              size="sm"
            >{`${(result.page - 1) * result.pageSize + 1}–${last} of ${result.total}`}</BodyText>
            <Group gap="xs">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>
                Newer
              </Button>
              <Button
                variant="secondary"
                disabled={last >= result.total}
                onClick={() => setPage(page + 1)}
              >
                Older
              </Button>
            </Group>
          </Group>
        )}
      </Stack>
    </Panel>
  );
}

// --- readings to review ------------------------------------------------------------------------

export function ReadingsToReviewPage() {
  const [result, setResult] = useState<Paged<Reading> | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [message, setMessage] = useState<string | undefined>();
  const [busy, setBusy] = useState<string | undefined>();
  const [rejecting, setRejecting] = useState<string | undefined>();
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();

  const load = useCallback(async () => {
    try {
      setResult(await api<Paged<Reading>>('GET', '/readings?pageSize=100'));
      setError(undefined);
    } catch (caught) {
      setError(describeError(caught));
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function decide(r: Reading, status: 'accepted' | 'rejected') {
    const body = {
      version: r.version,
      status,
      ...(status === 'rejected' && { reason: reason.trim() }),
    };
    const checked = check(readingReviewSchema, body);
    if (!checked.ok) {
      setReasonError(checked.errors['reason']);
      return;
    }
    setReasonError(undefined);
    setBusy(`${status}-${r.id}`);
    setMessage(undefined);
    try {
      await api('PATCH', `/readings/${r.id}`, body);
      setMessage(
        status === 'accepted'
          ? `${r.parameter} ${number(r.value)} ${r.unit} accepted.`
          : `${r.parameter} ${number(r.value)} ${r.unit} rejected.`,
      );
      setRejecting(undefined);
      setReason('');
      await load();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <Stack gap="lg" maw={1000}>
      <PageHeader
        title="Readings to review"
        description="Readings that do not follow the machine's earlier or later readings. Accept one if it is right, for example after a meter was replaced, or reject it with a reason. Someone else reviews the readings you recorded."
      />
      {message !== undefined && <Notice tone="success">{message}</Notice>}
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {result?.items.length === 0 && (
        <Panel>
          <BodyText>No readings wait for review.</BodyText>
        </Panel>
      )}
      <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {result?.items.map((r) => (
          <li key={r.id} data-review-reading={`${r.serial ?? r.machineId} ${r.value}`}>
            <Panel>
              <Stack gap="xs">
                <Group justify="space-between" wrap="wrap" gap="sm">
                  <Stack gap={2}>
                    <BodyText>{`${r.parameter}: ${number(r.value)} ${r.unit}`}</BodyText>
                    <BodyText dimmed size="sm">
                      {`Read ${at(r.observedAt, result.timeZone)} · by ${r.recordedBy ?? 'an import'}`}
                    </BodyText>
                    <Link to={`/machines/${r.machineId}`}>{`Machine ${r.serial ?? ''}`}</Link>
                  </Stack>
                  {r.recordedByMe ? (
                    <BodyText dimmed size="sm">
                      You recorded this; someone else reviews it.
                    </BodyText>
                  ) : (
                    <Group gap="xs">
                      <Button variant="secondary" onClick={() => setRejecting(r.id)}>
                        Reject
                      </Button>
                      <Button
                        loading={busy === `accepted-${r.id}`}
                        onClick={() => void decide(r, 'accepted')}
                      >
                        Accept
                      </Button>
                    </Group>
                  )}
                </Group>
                {rejecting === r.id && (
                  <Group align="flex-end" wrap="wrap" gap="xs">
                    <TextField
                      label="Why reject it"
                      name="reason"
                      value={reason}
                      onChange={setReason}
                      {...(reasonError !== undefined && { error: reasonError })}
                    />
                    <Button
                      variant="secondary"
                      loading={busy === `rejected-${r.id}`}
                      onClick={() => void decide(r, 'rejected')}
                    >
                      Reject reading
                    </Button>
                  </Group>
                )}
              </Stack>
            </Panel>
          </li>
        ))}
      </Stack>
    </Stack>
  );
}

import { Container, Group, Stack } from '@mantine/core';
import { qrIssueSchema, qrRemoveSchema } from '@machinecare/shared';
import { type CSSProperties, useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router';
import { ApiError, type Me, api, describeError } from '../access/api';
import { BodyText, Button, Notice, PageHeader, Panel, TextField } from '../components';
import { check } from '../forms/validate';
import type { MachineDetail } from './machines';

// QR labels (M2-9). A label is printable only when it is issued or replaced: the server keeps
// only the token's hash. The public page (/q/{token}) shows the label's card to anyone, and
// opens the machine for a signed-in person who may see it.

export interface Label {
  machineId: string;
  serial: string | null;
  url: string;
  hint: string;
  svg: string;
  tenantName: string;
  model: string;
  servicePhone: string | null;
}

const svgSource = (svg: string) => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;

// --- one label, drawn in millimetres -------------------------------------------------------------

function LabelArt({ label, size }: { label: Label; size: 'single' | 'sheet' }) {
  const box: CSSProperties =
    size === 'single'
      ? { width: '50mm', height: '25mm', padding: '2mm', gap: '2mm' }
      : { width: '70mm', height: '37mm', padding: '3mm', gap: '3mm' };
  const qr = size === 'single' ? '20mm' : '30mm';
  const text: CSSProperties = {
    fontSize: size === 'single' ? '6.5pt' : '8pt',
    lineHeight: 1.2,
    overflow: 'hidden',
  };
  return (
    <div
      data-label={label.hint}
      style={{ ...box, boxSizing: 'border-box', display: 'flex', alignItems: 'center' }}
    >
      <img src={svgSource(label.svg)} alt="" style={{ width: qr, height: qr, flex: 'none' }} />
      <div style={text}>
        <div style={{ fontWeight: 700 }}>{label.tenantName}</div>
        <div>{label.model}</div>
        <div style={{ fontWeight: 700, marginTop: '1mm' }}>Scan for service</div>
        {label.servicePhone && <div>{label.servicePhone}</div>}
        <div style={{ color: '#555' }}>{`…${label.hint}`}</div>
      </div>
    </div>
  );
}

/** The print page: one 50 × 25 mm label, or A4 sheets of 3 × 8 labels of 70 × 37 mm. */
export function PrintLabelsPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const state = location.state as {
    labels?: Label[];
    size?: 'single' | 'sheet';
    skipped?: { machineId: string; why: string }[];
  } | null;
  const labels = state?.labels ?? [];
  const size = state?.size ?? 'single';
  if (labels.length === 0) {
    return (
      <Stack gap="lg" maw={800}>
        <PageHeader title="Print labels" />
        <Notice tone="info">
          Labels can be printed only right after they are issued. Issue or replace a label from a
          machine, or choose machines on the Machines list.
        </Notice>
        <Group>
          <Button variant="secondary" onClick={() => void navigate('/machines')}>
            Back to machines
          </Button>
        </Group>
      </Stack>
    );
  }
  const sheets: Label[][] = [];
  for (let i = 0; i < labels.length; i += 24) sheets.push(labels.slice(i, i + 24));
  return (
    <Stack gap="lg">
      <style>{`
        @page { size: ${size === 'single' ? '50mm 25mm' : 'A4'}; margin: 0; }
        @media print {
          body * { visibility: hidden; }
          .mc-labels, .mc-labels * { visibility: visible; }
          .mc-labels { position: absolute; left: 0; top: 0; }
          .mc-sheet { page-break-after: always; }
        }
      `}</style>
      <div className="mc-no-print">
        <PageHeader
          title={size === 'single' ? 'Print the label' : `Print ${labels.length} labels`}
          description={
            size === 'single'
              ? 'A 50 × 25 mm label. Print it now: it cannot be printed again without replacing it.'
              : 'A4 sheets of 3 × 8 labels (70 × 37 mm). Print them now: they cannot be printed again without replacing them.'
          }
          actions={<Button onClick={() => window.print()}>Print</Button>}
        />
        {(state?.skipped ?? []).length > 0 && (
          <Notice tone="warning" title="Not labelled">
            {(state?.skipped ?? []).map((s) => `${s.machineId}: ${s.why}`).join('. ')}
          </Notice>
        )}
      </div>
      <div className="mc-labels">
        {size === 'single'
          ? labels.map((l) => <LabelArt key={l.hint} label={l} size="single" />)
          : sheets.map((sheet, i) => (
              <div
                key={i}
                className="mc-sheet"
                style={{
                  width: '210mm',
                  height: '297mm',
                  display: 'grid',
                  gridTemplateColumns: 'repeat(3, 70mm)',
                  gridTemplateRows: 'repeat(8, 37mm)',
                  alignContent: 'center',
                  background: 'white',
                }}
              >
                {sheet.map((l) => (
                  <LabelArt key={l.hint} label={l} size="sheet" />
                ))}
              </div>
            ))}
      </div>
    </Stack>
  );
}

// --- the label panel on the machine passport -----------------------------------------------------

export function QrPanel({ machine: m }: { machine: MachineDetail }) {
  const navigate = useNavigate();
  const [status, setStatus] = useState<{ hint: string; issuedAt: string } | null | undefined>();
  const [mode, setMode] = useState<'replace' | 'remove' | undefined>();
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string }>();
  const [busy, setBusy] = useState(false);
  // Labels are issued by staff who may change the machine (machines.manage).
  const canManage = m.canChange;
  const inService =
    m.approvalStatus === 'approved' &&
    m.lifecycleStatus !== 'retired' &&
    m.lifecycleStatus !== 'replaced';

  const load = useCallback(async () => {
    const got = await api<{ label: { hint: string; issuedAt: string } | null }>(
      'GET',
      `/machines/${m.id}/qr`,
    ).catch(() => undefined);
    setStatus(got?.label);
  }, [m.id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function issue() {
    const body = mode === 'replace' ? { reason: reason.trim() } : {};
    if (mode === 'replace' && reason.trim() === '') {
      setReasonError('Say why the label is replaced, such as "Label damaged"');
      return;
    }
    const checked = check(qrIssueSchema, body);
    if (!checked.ok) return;
    setBusy(true);
    try {
      const label = await api<Label>('POST', `/machines/${m.id}/qr`, body);
      void navigate('/machines/labels/print', { state: { labels: [label], size: 'single' } });
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
      setBusy(false);
    }
  }

  async function remove() {
    const checked = check(qrRemoveSchema, { reason: reason.trim() });
    if (!checked.ok) {
      setReasonError(checked.errors['reason']);
      return;
    }
    setBusy(true);
    try {
      await api('POST', `/machines/${m.id}/qr/remove`, { reason: reason.trim() });
      setMessage({ tone: 'success', text: 'Label removed. It no longer works.' });
      setMode(undefined);
      setReason('');
      await load();
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="QR label"
      description="Scanning the label opens this machine for your people, and a card with your service phone for anyone else."
    >
      <Stack gap="sm">
        {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
        <BodyText>
          {status === undefined
            ? 'Loading…'
            : status === null
              ? 'This machine has no label.'
              : `Label ending …${status.hint}, issued ${new Date(status.issuedAt).toLocaleDateString('en-IN', { dateStyle: 'medium' })}.`}
        </BodyText>
        {mode !== undefined && (
          <TextField
            label={mode === 'replace' ? 'Why replace it' : 'Why remove it'}
            name="qrReason"
            value={reason}
            onChange={setReason}
            {...(reasonError !== undefined && { error: reasonError })}
          />
        )}
        {canManage && inService && (
          <Group justify="flex-end" gap="xs">
            {mode !== undefined && (
              <Button variant="secondary" onClick={() => setMode(undefined)}>
                Cancel
              </Button>
            )}
            {status === null && (
              <Button loading={busy} onClick={() => void issue()}>
                Issue and print label
              </Button>
            )}
            {status && mode === undefined && (
              <>
                <Button variant="secondary" onClick={() => setMode('remove')}>
                  Remove label
                </Button>
                <Button variant="secondary" onClick={() => setMode('replace')}>
                  Replace label
                </Button>
              </>
            )}
            {mode === 'replace' && (
              <Button loading={busy} onClick={() => void issue()}>
                Replace and print
              </Button>
            )}
            {mode === 'remove' && (
              <Button loading={busy} onClick={() => void remove()}>
                Remove label
              </Button>
            )}
          </Group>
        )}
      </Stack>
    </Panel>
  );
}

// --- the scanned label (public) --------------------------------------------------------------------

interface Card {
  tenantName: string;
  model: string;
  servicePhone: string | null;
  logoUrl: string | null;
}

export function ScannedLabelPage() {
  const { token = '' } = useParams();
  const navigate = useNavigate();
  const [card, setCard] = useState<Card | undefined>();
  const [notice, setNotice] = useState<string | undefined>();

  // Never indexed by search engines (the API also says so).
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    return () => meta.remove();
  }, []);

  useEffect(() => {
    let cancelled = false;
    async function open() {
      const me = await api<Me>('GET', '/auth/me').catch(() => undefined);
      if (me?.session.kind === 'tenant') {
        try {
          const { machineId } = await api<{ machineId: string }>('GET', `/machines/by-qr/${token}`);
          if (!cancelled) void navigate(`/machines/${machineId}`, { replace: true });
          return;
        } catch (caught) {
          if (cancelled) return;
          if (caught instanceof ApiError && caught.code === 'PERMISSION_DENIED') {
            setNotice("This machine isn't assigned to you.");
          } else if (caught instanceof ApiError && caught.code === 'NOT_FOUND') {
            setNotice(
              'This label was not found. It may belong to another company, or have been replaced.',
            );
          } else {
            setNotice(describeError(caught));
          }
          return;
        }
      }
      try {
        const found = await api<Card>('GET', `/public/qr/${token}`);
        if (!cancelled) setCard(found);
      } catch (caught) {
        if (cancelled) return;
        setNotice(
          caught instanceof ApiError && caught.code === 'NOT_FOUND'
            ? 'This label is not in use.'
            : describeError(caught),
        );
      }
    }
    void open();
    return () => {
      cancelled = true;
    };
  }, [token, navigate]);

  return (
    <Container size={420} px="md" py="xl">
      <Stack gap="lg" align="stretch">
        {notice !== undefined && <Notice tone="info">{notice}</Notice>}
        {card === undefined && notice === undefined && <BodyText dimmed>Loading…</BodyText>}
        {card !== undefined && (
          <Panel>
            <Stack gap="md" align="center" data-card>
              {card.logoUrl && (
                <img
                  src={card.logoUrl}
                  alt=""
                  style={{ height: 64, width: 'auto', objectFit: 'contain' }}
                />
              )}
              <PageHeader title={card.tenantName} description={card.model} />
              {card.servicePhone && (
                <Button onClick={() => (window.location.href = `tel:${card.servicePhone}`)}>
                  {`Call service: ${card.servicePhone}`}
                </Button>
              )}
              <Link to="/sign-in" state={{ returnTo: `/q/${token}` }}>
                Sign in to see this machine
              </Link>
            </Stack>
          </Panel>
        )}
      </Stack>
    </Container>
  );
}

/** Choosing machines for an A4 sheet on the Machines list. */
export async function printSheet(
  machineIds: string[],
  navigate: ReturnType<typeof useNavigate>,
): Promise<void> {
  const result = await api<{ labels: Label[]; skipped: { machineId: string; why: string }[] }>(
    'POST',
    '/machines/qr/labels',
    { machineIds },
  );
  void navigate('/machines/labels/print', {
    state: { labels: result.labels, skipped: result.skipped, size: 'sheet' },
  });
}

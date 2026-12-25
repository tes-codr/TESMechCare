import { Grid, Group, SimpleGrid, Stack } from '@mantine/core';
import { configurationPutSchema, machinePatchSchema } from '@machinecare/shared';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { ApiError, api, describeError } from '../access/api';
import {
  BodyText,
  Button,
  CheckboxField,
  Detail,
  DetailList,
  Notice,
  PageHeader,
  Panel,
  SelectField,
  StatusBadge,
  TextAreaField,
  TextField,
} from '../components';
import type { CustomerDetail } from '../customers/customers';
import { DocumentsPanel } from '../files/DocumentsPanel';
import { check } from '../forms/validate';
import {
  CONNECTIVITY_LABEL,
  type MachineDetail,
  OPERATING_LABEL,
  orNull,
  serialOwner,
  serialText,
  statusOf,
} from './machines';
import { DistributorPanel, EndOfServicePanel, OwnershipPanel } from './OwnershipPanels';
import { QrPanel } from './QrPages';
import { ReadingsPanel, TimelinePanel } from './ReadingsPanels';

// Machine passport (M2-6): status and the next action first (approve, reject, send again), then
// the details, configuration, components and documents. Changes use the version the page loaded,
// so two people editing at once never overwrite each other silently. On a wide screen the record
// is on the left and the label, servicing and end-of-service panels on the right (D-087).

type Message = { tone: 'success' | 'error'; text: string; machineId?: string | null } | undefined;

const shown = (value: string | null | undefined) => value ?? 'Not recorded';

export function MachinePage() {
  const { id = '' } = useParams();
  const location = useLocation();
  const [machine, setMachine] = useState<MachineDetail | undefined>();
  const [message, setMessage] = useState<Message>(() => {
    const notice = (location.state as { notice?: string } | null)?.notice;
    return notice ? { tone: 'success', text: notice } : undefined;
  });
  const [busy, setBusy] = useState<string | undefined>();
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [editing, setEditing] = useState<'details' | 'configuration' | undefined>();
  // Counts saved changes, so the ownership history reloads after each one.
  const [saved, setSaved] = useState(0);

  const load = useCallback(async () => {
    try {
      setMachine(await api<MachineDetail>('GET', `/machines/${id}`));
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function act(key: string, run: () => Promise<unknown>, done: string) {
    setBusy(key);
    setMessage(undefined);
    try {
      await run();
      await load();
      setSaved((n) => n + 1);
      setMessage({ tone: 'success', text: done });
      return true;
    } catch (caught) {
      setMessage({
        tone: 'error',
        text: describeError(caught),
        machineId: caught instanceof ApiError ? serialOwner(caught.details) : null,
      });
      return false;
    } finally {
      setBusy(undefined);
    }
  }

  if (machine === undefined) {
    return (
      <Stack gap="lg">
        {message !== undefined ? (
          <Notice tone={message.tone}>{message.text}</Notice>
        ) : (
          <BodyText dimmed>Loading…</BodyText>
        )}
      </Stack>
    );
  }
  const m = machine;

  async function reject() {
    if (reason.trim() === '') {
      setReasonError('Say why, so the distributor can correct it');
      return;
    }
    setReasonError(undefined);
    const ok = await act(
      'reject',
      () => api('POST', `/machines/${m.id}/reject`, { version: m.version, reason: reason.trim() }),
      'Machine rejected. The distributor sees your reason.',
    );
    if (ok) setReason('');
  }

  return (
    <Stack gap="lg">
      <PageHeader
        breadcrumbs={[{ label: 'All machines', href: '/machines' }, { label: serialText(m) }]}
        title={serialText(m)}
        status={<StatusBadge status={statusOf(m)} />}
        description={`${m.model.name} · ${m.manufacturer.name} · Machine ID ${m.id}`}
      />
      {message !== undefined && (
        <Notice tone={message.tone}>
          {message.text}
          {message.machineId != null && (
            <>
              {' '}
              <Link to={`/machines/${message.machineId}`}>Open that machine</Link>
            </>
          )}
        </Notice>
      )}

      <Grid gap="lg">
        <Grid.Col span={{ base: 12, lg: 8 }}>
          <Stack gap="lg">
            <Panel title="Status">
              <Stack gap="sm">
                {/* The status badge is next to the title; here, what it means and what to do. */}
                {m.approvalStatus === 'approved' && (
                  <BodyText>{`Operating status: ${OPERATING_LABEL[m.operatingStatus] ?? m.operatingStatus}`}</BodyText>
                )}
                {m.approvalStatus === 'pending' && !m.canApprove && (
                  <BodyText>
                    Waiting for the manufacturer’s approval. Contracts and service work can use this
                    machine once it is approved.
                  </BodyText>
                )}
                {m.approvalStatus === 'rejected' && (
                  <Notice tone="warning" title="Rejected">
                    {`${m.rejectionReason ?? ''} `}
                    {m.canResubmit
                      ? 'Correct the details below, then send it again.'
                      : 'The distributor that registered it can correct it and send it again.'}
                  </Notice>
                )}
                {m.canApprove && (
                  <Stack gap="xs">
                    <BodyText>
                      {`Registered by ${m.createdByDistributor?.name ?? 'a distributor'}. Check the details, then approve it or reject it with a reason.`}
                    </BodyText>
                    <TextAreaField
                      label="Reason for rejecting"
                      name="rejectionReason"
                      value={reason}
                      onChange={setReason}
                      {...(reasonError !== undefined && { error: reasonError })}
                    />
                    <Group justify="flex-end">
                      <Button
                        variant="secondary"
                        loading={busy === 'reject'}
                        onClick={() => void reject()}
                      >
                        Reject
                      </Button>
                      <Button
                        loading={busy === 'approve'}
                        onClick={() =>
                          void act(
                            'approve',
                            () => api('POST', `/machines/${m.id}/approve`, { version: m.version }),
                            'Machine approved.',
                          )
                        }
                      >
                        Approve
                      </Button>
                    </Group>
                  </Stack>
                )}
                {m.canResubmit && (
                  <Group justify="flex-end">
                    <Button
                      loading={busy === 'resubmit'}
                      onClick={() =>
                        void act(
                          'resubmit',
                          () => api('POST', `/machines/${m.id}/resubmit`, { version: m.version }),
                          'Sent again. It waits for the manufacturer’s approval.',
                        )
                      }
                    >
                      Send again for approval
                    </Button>
                  </Group>
                )}
              </Stack>
            </Panel>

            {editing === 'details' ? (
              <DetailsForm
                machine={m}
                busy={busy === 'details'}
                onCancel={() => setEditing(undefined)}
                onSave={async (patch) => {
                  const ok = await act(
                    'details',
                    () => api('PATCH', `/machines/${m.id}`, { version: m.version, ...patch }),
                    'Details saved.',
                  );
                  if (ok) setEditing(undefined);
                }}
              />
            ) : (
              <Panel
                title="Details"
                {...(m.canChange && {
                  actions: (
                    <Button variant="secondary" onClick={() => setEditing('details')}>
                      Edit details
                    </Button>
                  ),
                })}
              >
                <Stack gap="sm">
                  <DetailList>
                    <Detail label="Owner">
                      <Link to={`/customers/${m.owner.id}`}>{m.owner.name}</Link>
                    </Detail>
                    <Detail label="Operator">{m.operator?.name ?? 'The owner'}</Detail>
                    <Detail label="Pays for service">{m.payingCustomer.name}</Detail>
                    <Detail label="Site">{m.site.name}</Detail>
                    <Detail label="Servicing distributor">
                      {m.servicingDistributor?.name ?? 'Your own team'}
                    </Detail>
                    <Detail label="Selling distributor">{shown(m.sellingDistributor?.name)}</Detail>
                    <Detail label="Manufactured">{shown(m.manufactureDate)}</Detail>
                    <Detail label="Delivered">{shown(m.deliveryDate)}</Detail>
                    <Detail label="Installed">{shown(m.installationDate)}</Detail>
                    <Detail label="Activated">{shown(m.activationDate)}</Detail>
                    <Detail label="Connectivity">
                      {CONNECTIVITY_LABEL[m.connectivityMode] ?? m.connectivityMode}
                    </Detail>
                    <Detail label="Invoice or order reference">{shown(m.commercialRefs)}</Detail>
                    {m.replaces && (
                      <Detail label="Replaces">
                        <Link to={`/machines/${m.replaces}`}>The earlier machine</Link>
                      </Detail>
                    )}
                  </DetailList>
                </Stack>
              </Panel>
            )}

            <OwnershipPanel machine={m} act={act} busy={busy} reloadKey={saved} />

            {editing === 'configuration' ? (
              <ConfigurationForm
                machine={m}
                busy={busy === 'configuration'}
                onCancel={() => setEditing(undefined)}
                onSave={async (entries) => {
                  const ok = await act(
                    'configuration',
                    () =>
                      api('PUT', `/machines/${m.id}/configuration`, {
                        version: m.version,
                        entries,
                      }),
                    'Configuration saved.',
                  );
                  if (ok) setEditing(undefined);
                }}
              />
            ) : (
              <Panel
                title="Configuration"
                description="Accessories, firmware and software versions."
                {...(m.canChange && {
                  actions: (
                    <Button variant="secondary" onClick={() => setEditing('configuration')}>
                      Edit configuration
                    </Button>
                  ),
                })}
              >
                {m.configuration.length === 0 ? (
                  <BodyText dimmed>Nothing recorded yet.</BodyText>
                ) : (
                  <DetailList>
                    {m.configuration.map((c) => (
                      <Detail key={c.name} label={c.name}>
                        {c.value}
                      </Detail>
                    ))}
                  </DetailList>
                )}
              </Panel>
            )}

            <ReadingsPanel machine={m} onRecorded={() => setSaved((n) => n + 1)} />

            <ComponentsPanel machine={m} act={act} busy={busy} />

            <DocumentsPanel
              ownerPath={`/machines/${m.id}`}
              canManage={m.canChange}
              attachmentPath={(attachment) => `/machines/${m.id}/attachments/${attachment}`}
            />

            <TimelinePanel machineId={m.id} reloadKey={saved} />
          </Stack>
        </Grid.Col>
        <Grid.Col span={{ base: 12, lg: 4 }}>
          <Stack gap="lg">
            <QrPanel machine={m} />
            <DistributorPanel machine={m} act={act} busy={busy} />
            <EndOfServicePanel machine={m} act={act} busy={busy} />
          </Stack>
        </Grid.Col>
      </Grid>
    </Stack>
  );
}

function DetailsForm({
  machine: m,
  busy,
  onCancel,
  onSave,
}: {
  machine: MachineDetail;
  busy: boolean;
  onCancel: () => void;
  onSave: (patch: Record<string, unknown>) => Promise<void>;
}) {
  const [form, setForm] = useState({
    serial: m.serial ?? '',
    noSerial: m.serial === null,
    reason: m.serialMissingReason ?? '',
    siteId: m.site.id,
    manufactureDate: m.manufactureDate ?? '',
    deliveryDate: m.deliveryDate ?? '',
    installationDate: m.installationDate ?? '',
    activationDate: m.activationDate ?? '',
    commercialRefs: m.commercialRefs ?? '',
  });
  const [sites, setSites] = useState<{ id: string; name: string; customer: string }[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set =
    <K extends keyof typeof form>(key: K) =>
    (value: (typeof form)[K]) =>
      setForm((f) => ({ ...f, [key]: value }));
  const operatorId = m.operator?.id ?? '';

  // Sites of the current owner and operator: the machine moves between them here (M2-7: the
  // owner, operator and payer change in the Ownership panel).
  useEffect(() => {
    const ids = [m.owner.id, operatorId].filter((c) => c !== '');
    Promise.all(ids.map((c) => api<CustomerDetail>('GET', `/customers/${c}`)))
      .then((found) => {
        const all = found.flatMap((c) =>
          c.sites
            .filter((s) => s.status === 'active' || s.id === m.site.id)
            .map((s) => ({ id: s.id, name: s.name, customer: c.display_name })),
        );
        setSites(all);
        setForm((f) => (all.some((s) => s.id === f.siteId) ? f : { ...f, siteId: '' }));
      })
      .catch(() => setSites([]));
  }, [m.owner.id, m.site.id, operatorId]);

  function submit(event: FormEvent) {
    event.preventDefault();
    const serialChanged =
      form.noSerial !== (m.serial === null) ||
      (form.noSerial
        ? form.reason.trim() !== (m.serialMissingReason ?? '')
        : form.serial.trim() !== m.serial);
    const patch = {
      ...(serialChanged && {
        serial: form.noSerial ? null : orNull(form.serial),
        serialMissingReason: form.noSerial ? orNull(form.reason) : null,
      }),
      ...(form.siteId !== m.site.id && form.siteId !== '' && { siteId: form.siteId }),
      manufactureDate: orNull(form.manufactureDate),
      deliveryDate: orNull(form.deliveryDate),
      installationDate: orNull(form.installationDate),
      activationDate: orNull(form.activationDate),
      commercialRefs: orNull(form.commercialRefs),
    };
    const checked = check(machinePatchSchema, { version: m.version, ...patch });
    const found = {
      ...(checked.ok ? {} : checked.errors),
      ...(form.siteId === '' && { siteId: 'Choose the site the machine is at now' }),
    };
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    void onSave(patch);
  }

  const err = (key: string) => (errors[key] !== undefined ? { error: errors[key] } : {});
  return (
    <Panel title="Edit details">
      <form onSubmit={submit} noValidate aria-label="Edit details">
        <Stack gap="sm">
          <CheckboxField
            label="The machine has no serial number plate"
            name="noSerial"
            checked={form.noSerial}
            onChange={set('noSerial')}
          />
          {form.noSerial ? (
            <TextField
              label="Why there is no serial number"
              name="serialMissingReason"
              value={form.reason}
              onChange={set('reason')}
              {...err('serial')}
            />
          ) : (
            <TextField
              label="Serial number"
              name="serial"
              value={form.serial}
              onChange={set('serial')}
              description="Correcting a serial keeps the Machine ID."
              {...err('serial')}
            />
          )}
          <SelectField
            label="Site"
            name="siteId"
            value={form.siteId}
            onChange={set('siteId')}
            description="A site of the owner, or of the operator."
            options={[
              { value: '', label: 'Choose a site' },
              ...sites.map((s) => ({ value: s.id, label: `${s.name} (${s.customer})` })),
            ]}
            {...err('siteId')}
          />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextField
              label="Manufactured"
              name="manufactureDate"
              type="date"
              value={form.manufactureDate}
              onChange={set('manufactureDate')}
            />
            <TextField
              label="Delivered"
              name="deliveryDate"
              type="date"
              value={form.deliveryDate}
              onChange={set('deliveryDate')}
            />
            <TextField
              label="Installed"
              name="installationDate"
              type="date"
              value={form.installationDate}
              onChange={set('installationDate')}
            />
            <TextField
              label="Activated"
              name="activationDate"
              type="date"
              value={form.activationDate}
              onChange={set('activationDate')}
            />
          </SimpleGrid>
          <TextField
            label="Invoice or order reference"
            name="commercialRefs"
            value={form.commercialRefs}
            onChange={set('commercialRefs')}
          />
          <Group justify="flex-end">
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Save details
            </Button>
          </Group>
        </Stack>
      </form>
    </Panel>
  );
}

function ConfigurationForm({
  machine,
  busy,
  onCancel,
  onSave,
}: {
  machine: MachineDetail;
  busy: boolean;
  onCancel: () => void;
  onSave: (entries: { name: string; value: string }[]) => Promise<void>;
}) {
  const [rows, setRows] = useState(() =>
    [...machine.configuration, { name: '', value: '' }].map((c) => ({
      ...c,
      key: crypto.randomUUID(),
    })),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});

  function submit(event: FormEvent) {
    event.preventDefault();
    // A row left empty is removed; the history keeps what it was.
    const entries = rows
      .filter((r) => r.name.trim() !== '' || r.value.trim() !== '')
      .map((r) => ({ name: r.name.trim(), value: r.value.trim() }));
    const checked = check(configurationPutSchema, { version: machine.version, entries });
    setErrors(checked.ok ? {} : checked.errors);
    if (checked.ok) void onSave(entries);
  }

  const setRow = (i: number, change: Partial<{ name: string; value: string }>) =>
    setRows((all) => all.map((r, j) => (j === i ? { ...r, ...change } : r)));
  return (
    <Panel
      title="Edit configuration"
      description="Clear a row to remove it. Adding the same name again restores it."
    >
      <form onSubmit={submit} noValidate aria-label="Edit configuration">
        <Stack gap="xs">
          {errors['entries'] !== undefined && <Notice tone="error">{errors['entries']}</Notice>}
          {rows.map((row, i) => (
            <SimpleGrid key={row.key} cols={{ base: 1, sm: 2 }}>
              <TextField
                label="Name"
                name={`configName-${i}`}
                value={row.name}
                onChange={(name) => setRow(i, { name })}
                {...(errors[`entries.${i}.name`] !== undefined && {
                  error: errors[`entries.${i}.name`],
                })}
              />
              <TextField
                label="Value"
                name={`configValue-${i}`}
                value={row.value}
                onChange={(value) => setRow(i, { value })}
                {...(errors[`entries.${i}.value`] !== undefined && {
                  error: errors[`entries.${i}.value`],
                })}
              />
            </SimpleGrid>
          ))}
          <Group justify="space-between">
            <Button
              variant="secondary"
              onClick={() =>
                setRows((all) => [...all, { name: '', value: '', key: crypto.randomUUID() }])
              }
            >
              Add another
            </Button>
            <Group gap="xs">
              <Button variant="secondary" onClick={onCancel}>
                Cancel
              </Button>
              <Button type="submit" loading={busy}>
                Save configuration
              </Button>
            </Group>
          </Group>
        </Stack>
      </form>
    </Panel>
  );
}

function ComponentsPanel({
  machine: m,
  act,
  busy,
}: {
  machine: MachineDetail;
  act: (key: string, run: () => Promise<unknown>, done: string) => Promise<boolean>;
  busy: string | undefined;
}) {
  const [name, setName] = useState('');
  const [serial, setSerial] = useState('');
  const [nameError, setNameError] = useState<string | undefined>();
  const [newId, setNewId] = useState(() => crypto.randomUUID());
  const today = new Date().toISOString().slice(0, 10);

  async function add(event: FormEvent) {
    event.preventDefault();
    if (name.trim() === '') {
      setNameError('Enter the component name');
      return;
    }
    setNameError(undefined);
    const ok = await act(
      'component',
      () =>
        api('POST', `/machines/${m.id}/components`, {
          id: newId,
          name: name.trim(),
          serial: orNull(serial),
        }),
      `${name.trim()} added.`,
    );
    if (ok) {
      setName('');
      setSerial('');
      setNewId(crypto.randomUUID());
    }
  }

  return (
    <Panel
      title="Components"
      description="Fitted parts with their serials. Removed parts stay listed with the date."
    >
      <Stack gap="xs">
        {m.components.length === 0 && <BodyText dimmed>No components recorded.</BodyText>}
        <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {m.components.map((c) => (
            <Group
              key={c.id}
              component="li"
              justify="space-between"
              wrap="wrap"
              gap="xs"
              data-component={c.name}
            >
              <Stack gap={0}>
                <BodyText>{c.name}</BodyText>
                <BodyText dimmed size="sm">
                  {[
                    c.serial ? `Serial ${c.serial}` : 'No serial recorded',
                    c.installedAt ? `Installed ${c.installedAt}` : null,
                    c.removedAt ? `Removed ${c.removedAt}` : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </BodyText>
              </Stack>
              {m.canChange && c.removedAt === null && (
                <Button
                  variant="secondary"
                  loading={busy === `remove-${c.id}`}
                  onClick={() =>
                    void act(
                      `remove-${c.id}`,
                      () =>
                        api('PATCH', `/machine-components/${c.id}`, {
                          version: c.version,
                          removedAt: today,
                        }),
                      `${c.name} marked as removed today.`,
                    )
                  }
                >
                  Mark removed
                </Button>
              )}
            </Group>
          ))}
        </Stack>
        {m.canChange && (
          <form onSubmit={(event) => void add(event)} noValidate aria-label="Add component">
            <SimpleGrid cols={{ base: 1, sm: 3 }}>
              <TextField
                label="Component"
                name="componentName"
                value={name}
                onChange={setName}
                {...(nameError !== undefined && { error: nameError })}
              />
              <TextField
                label="Serial"
                name="componentSerial"
                value={serial}
                onChange={setSerial}
              />
              <Group align="flex-end">
                <Button type="submit" variant="secondary" loading={busy === 'component'}>
                  Add component
                </Button>
              </Group>
            </SimpleGrid>
          </form>
        )}
      </Stack>
    </Panel>
  );
}

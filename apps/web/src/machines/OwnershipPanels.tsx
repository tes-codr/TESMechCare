import { Group, SimpleGrid, Stack } from '@mantine/core';
import {
  distributorChangeSchema,
  operatorChangeSchema,
  payingCustomerSchema,
  replaceSchema,
  retireSchema,
  transferSchema,
} from '@machinecare/shared';
import { type FormEvent, type ReactNode, useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, describeError } from '../access/api';
import {
  BodyText,
  Button,
  CheckboxField,
  Notice,
  PageHeader,
  Panel,
  SelectField,
  StatusBadge,
  TextField,
} from '../components';
import type { CustomerDetail, CustomerSummary } from '../customers/customers';
import { check } from '../forms/validate';
import { type MachineDetail, orNull } from './machines';

// The machine passport's ownership panels (M2-7): owner, operator and payer changes (now or at
// 00:00 on a later date in your company's time zone), the servicing distributor, replace and
// retire. Only shown to people who may make these changes; the API checks every one again.

type Act = (key: string, run: () => Promise<unknown>, done: string) => Promise<boolean>;

export interface OwnershipChange {
  id: string;
  kind: 'owner' | 'operator' | 'paying';
  from: string | null;
  to: string | null;
  toSite: string | null;
  effectiveAt: string;
  status: 'applied' | 'waiting' | 'cancelled' | 'needs_review';
  review: string | null;
  reason: string;
  version: number;
  machineId: string;
  serial: string | null;
}

const KIND: Record<OwnershipChange['kind'], string> = {
  owner: 'Owner',
  operator: 'Operator',
  paying: 'Paying customer',
};

export const changeText = (c: OwnershipChange) =>
  `${KIND[c.kind]}: ${c.from ?? 'none'} → ${c.to ?? 'none'}${c.toSite ? ` (${c.toSite})` : ''}`;

const dayOf = (iso: string) => new Date(iso).toLocaleDateString('en-IN', { dateStyle: 'medium' });

function useErrors() {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const err = (key: string) => (errors[key] !== undefined ? { error: errors[key] } : {});
  return { errors, setErrors, err };
}

/** Active customers, filtered by a search, for choosing a new owner or operator. */
function useCustomers(search: string, except: string[]) {
  const [customers, setCustomers] = useState<CustomerSummary[]>([]);
  const key = except.join(',');
  useEffect(() => {
    const query = new URLSearchParams({ status: 'active', pageSize: '100' });
    if (search.trim() !== '') query.set('search', search.trim());
    const timer = setTimeout(() => {
      api<{ items: CustomerSummary[] }>('GET', `/customers?${query.toString()}`)
        .then((r) => setCustomers(r.items.filter((c) => !key.split(',').includes(c.id))))
        .catch(() => setCustomers([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [search, key]);
  return customers;
}

/** Active sites of these customers, labelled with the customer. */
function useSites(customerIds: string[]) {
  const [sites, setSites] = useState<{ id: string; name: string; customerId: string }[]>([]);
  const key = customerIds.filter(Boolean).join(',');
  useEffect(() => {
    if (key === '') return setSites([]);
    Promise.all(key.split(',').map((c) => api<CustomerDetail>('GET', `/customers/${c}`)))
      .then((found) =>
        setSites(
          found.flatMap((c) =>
            c.sites
              .filter((s) => s.status === 'active')
              .map((s) => ({ id: s.id, name: `${s.name} (${c.display_name})`, customerId: c.id })),
          ),
        ),
      )
      .catch(() => setSites([]));
  }, [key]);
  return sites;
}

function WhenFields({
  now,
  date,
  onNow,
  onDate,
  error,
}: {
  now: boolean;
  date: string;
  onNow: (v: boolean) => void;
  onDate: (v: string) => void;
  error?: string;
}) {
  return (
    <SimpleGrid cols={{ base: 1, sm: 2 }}>
      <SelectField
        label="When"
        name="when"
        value={now ? 'now' : 'later'}
        onChange={(v) => onNow(v === 'now')}
        options={[
          { value: 'now', label: 'Now' },
          { value: 'later', label: 'On a later date' },
        ]}
      />
      {!now && (
        <TextField
          label="Date"
          name="effectiveDate"
          type="date"
          value={date}
          onChange={onDate}
          description="Applied at 00:00 on this date in your company's time zone."
          {...(error !== undefined && { error })}
        />
      )}
    </SimpleGrid>
  );
}

function Form({
  title,
  description,
  label,
  busy,
  onSubmit,
  onCancel,
  children,
}: {
  title: string;
  description?: string;
  label: string;
  busy: boolean;
  onSubmit: () => void;
  onCancel: () => void;
  children: ReactNode;
}) {
  return (
    <Panel title={title} {...(description !== undefined && { description })}>
      <form
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          onSubmit();
        }}
        noValidate
        aria-label={title}
      >
        <Stack gap="sm">
          {children}
          <Group justify="flex-end">
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              {label}
            </Button>
          </Group>
        </Stack>
      </form>
    </Panel>
  );
}

// --- ownership ---------------------------------------------------------------------------------

export function OwnershipPanel({
  machine: m,
  act,
  busy,
  reloadKey,
}: {
  machine: MachineDetail;
  act: Act;
  busy: string | undefined;
  reloadKey: number;
}) {
  const [history, setHistory] = useState<OwnershipChange[]>([]);
  const [editing, setEditing] = useState<'transfer' | 'operator' | 'payer' | undefined>();
  const [cancelling, setCancelling] = useState<string | undefined>();
  const [cancelReason, setCancelReason] = useState('');
  const load = useCallback(async () => {
    setHistory(await api<OwnershipChange[]>('GET', `/machines/${m.id}/ownership`).catch(() => []));
  }, [m.id]);
  useEffect(() => {
    void load();
  }, [load, reloadKey]);

  const waiting = history.filter((h) => h.status === 'waiting');
  const done = (ok: boolean) => {
    if (ok) setEditing(undefined);
  };
  return (
    <>
      <Panel
        title="Ownership"
        description="Who owns, operates and pays for the machine, and every change with its reason."
      >
        <Stack gap="sm">
          <SimpleGrid cols={{ base: 1, sm: 3 }}>
            <Stack gap={0}>
              <BodyText dimmed size="sm">
                Owner
              </BodyText>
              <BodyText>{m.owner.name}</BodyText>
            </Stack>
            <Stack gap={0}>
              <BodyText dimmed size="sm">
                Operator
              </BodyText>
              <BodyText>{m.operator?.name ?? 'The owner'}</BodyText>
            </Stack>
            <Stack gap={0}>
              <BodyText dimmed size="sm">
                Pays for service
              </BodyText>
              <BodyText>{m.payingCustomer.name}</BodyText>
            </Stack>
          </SimpleGrid>
          {waiting.map((w) => (
            <Notice key={w.id} tone="info" title={`Waiting until ${dayOf(w.effectiveAt)}`}>
              <Stack gap="xs">
                <span>{`${changeText(w)}. ${w.reason}`}</span>
                {m.canTransfer &&
                  (cancelling === w.id ? (
                    <Group align="flex-end" wrap="wrap" gap="xs">
                      <TextField
                        label="Why cancel"
                        name="cancelReason"
                        value={cancelReason}
                        onChange={setCancelReason}
                      />
                      <Button
                        variant="secondary"
                        loading={busy === `cancel-${w.id}`}
                        onClick={() =>
                          void act(
                            `cancel-${w.id}`,
                            () =>
                              api('POST', `/ownership-changes/${w.id}/cancel`, {
                                version: w.version,
                                reason: cancelReason.trim(),
                              }),
                            'Waiting change cancelled.',
                          ).then((ok) => ok && setCancelling(undefined))
                        }
                      >
                        Cancel change
                      </Button>
                    </Group>
                  ) : (
                    <Group>
                      <Button variant="secondary" onClick={() => setCancelling(w.id)}>
                        Cancel this change
                      </Button>
                    </Group>
                  ))}
              </Stack>
            </Notice>
          ))}
          {m.canTransfer && editing === undefined && (
            <Group justify="flex-end" gap="xs">
              <Button variant="secondary" onClick={() => setEditing('payer')}>
                Change payer
              </Button>
              <Button variant="secondary" onClick={() => setEditing('operator')}>
                Change operator
              </Button>
              <Button onClick={() => setEditing('transfer')}>Transfer</Button>
            </Group>
          )}
          {history.filter((h) => h.status !== 'waiting').length > 0 && (
            <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {history
                .filter((h) => h.status !== 'waiting')
                .map((h) => (
                  <Group
                    key={h.id}
                    component="li"
                    justify="space-between"
                    wrap="wrap"
                    gap="xs"
                    data-change={h.kind}
                  >
                    <Stack gap={0}>
                      <BodyText>{changeText(h)}</BodyText>
                      <BodyText dimmed size="sm">
                        {`${dayOf(h.effectiveAt)} · ${h.review ?? h.reason}`}
                      </BodyText>
                    </Stack>
                    <StatusBadge status={`change_${h.status}`} />
                  </Group>
                ))}
            </Stack>
          )}
        </Stack>
      </Panel>
      {editing === 'transfer' && (
        <TransferForm
          machine={m}
          busy={busy === 'transfer'}
          onCancel={() => setEditing(undefined)}
          onSave={(body, text) =>
            act('transfer', () => api('POST', `/machines/${m.id}/transfer`, body), text).then(done)
          }
        />
      )}
      {editing === 'operator' && (
        <OperatorForm
          machine={m}
          busy={busy === 'operator'}
          onCancel={() => setEditing(undefined)}
          onSave={(body, text) =>
            act('operator', () => api('POST', `/machines/${m.id}/operator`, body), text).then(done)
          }
        />
      )}
      {editing === 'payer' && (
        <PayerForm
          machine={m}
          busy={busy === 'payer'}
          onCancel={() => setEditing(undefined)}
          onSave={(body) =>
            act(
              'payer',
              () => api('POST', `/machines/${m.id}/paying-customer`, body),
              'Paying customer changed.',
            ).then(done)
          }
        />
      )}
    </>
  );
}

type Save = (body: Record<string, unknown>, done: string) => Promise<void>;

function TransferForm({
  machine: m,
  busy,
  onCancel,
  onSave,
}: {
  machine: MachineDetail;
  busy: boolean;
  onCancel: () => void;
  onSave: Save;
}) {
  const [find, setFind] = useState('');
  const [to, setTo] = useState('');
  const [siteId, setSiteId] = useState('');
  const [now, setNow] = useState(true);
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const [docs, setDocs] = useState<{ id: string; title: string; kept_after_transfer: boolean }[]>(
    [],
  );
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const { setErrors, err, errors } = useErrors();
  const customers = useCustomers(find, [m.owner.id]);
  const sites = useSites([to]);
  useEffect(() => {
    // The documents ticked now are shown ticked, so nothing carries over unseen (fix 1).
    api<{ id: string; title: string; kept_after_transfer: boolean }[]>(
      'GET',
      `/machines/${m.id}/attachments`,
    )
      .then((found) => {
        setDocs(found);
        setKeep(new Set(found.filter((d) => d.kept_after_transfer).map((d) => d.id)));
      })
      .catch(() => setDocs([]));
  }, [m.id]);
  // The new owner's first site is filled in.
  useEffect(() => {
    setSiteId(sites[0]?.id ?? '');
  }, [sites]);

  function submit() {
    const body = {
      version: m.version,
      toCustomerId: to,
      toSiteId: orNull(siteId),
      effectiveDate: now ? null : orNull(date),
      reason: reason.trim(),
      keepDocumentIds: [...keep],
    };
    const checked = check(transferSchema, body);
    const found = {
      ...(checked.ok ? {} : checked.errors),
      ...(!now && date === '' && { effectiveDate: 'Choose the date' }),
    };
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    void onSave(
      body,
      now ? 'Machine transferred.' : `Transfer scheduled for ${dayOf(`${date}T00:00:00`)}.`,
    );
  }
  return (
    <Form
      title="Transfer to a new owner"
      description="The previous owner sees nothing of this machine once the transfer applies; the new owner sees only the service summary and the documents you keep."
      label={now ? 'Transfer now' : 'Schedule transfer'}
      busy={busy}
      onSubmit={submit}
      onCancel={onCancel}
    >
      <TextField
        label="Find customer"
        name="findOwner"
        type="search"
        value={find}
        onChange={setFind}
      />
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        <SelectField
          label="New owner"
          name="toCustomerId"
          value={to}
          onChange={setTo}
          options={[
            { value: '', label: 'Choose the new owner' },
            ...customers.map((c) => ({ value: c.id, label: c.display_name })),
          ]}
          {...err('toCustomerId')}
        />
        <SelectField
          label="Site"
          name="toSiteId"
          value={siteId}
          onChange={setSiteId}
          options={[
            {
              value: '',
              label: to === '' ? 'Choose the new owner first' : 'Keep the current site',
            },
            ...sites.map((s) => ({ value: s.id, label: s.name })),
          ]}
          {...err('toSiteId')}
        />
      </SimpleGrid>
      <WhenFields
        now={now}
        date={date}
        onNow={setNow}
        onDate={setDate}
        {...(errors['effectiveDate'] !== undefined && { error: errors['effectiveDate'] })}
      />
      <TextField
        label="Reason"
        name="reason"
        value={reason}
        onChange={setReason}
        {...err('reason')}
      />
      {docs.length > 0 && (
        <Stack gap={4}>
          <BodyText size="sm">Documents the new owner may see</BodyText>
          {docs.map((d) => (
            <CheckboxField
              key={d.id}
              label={d.title}
              name={`keep-${d.id}`}
              checked={keep.has(d.id)}
              onChange={(on) =>
                setKeep((all) => {
                  const next = new Set(all);
                  if (on) next.add(d.id);
                  else next.delete(d.id);
                  return next;
                })
              }
            />
          ))}
        </Stack>
      )}
    </Form>
  );
}

function OperatorForm({
  machine: m,
  busy,
  onCancel,
  onSave,
}: {
  machine: MachineDetail;
  busy: boolean;
  onCancel: () => void;
  onSave: Save;
}) {
  const [find, setFind] = useState('');
  const [operator, setOperator] = useState('');
  const [siteId, setSiteId] = useState('');
  const [now, setNow] = useState(true);
  const [date, setDate] = useState('');
  const [reason, setReason] = useState('');
  const { setErrors, err, errors } = useErrors();
  const customers = useCustomers(find, [m.owner.id, m.operator?.id ?? '']);
  // The new operator's sites, or the owner's when the operator is removed.
  const sites = useSites([operator === '' ? m.owner.id : operator]);

  function submit() {
    const body = {
      version: m.version,
      operatorCustomerId: operator === '' ? null : operator,
      siteId: orNull(siteId),
      effectiveDate: now ? null : orNull(date),
      reason: reason.trim(),
    };
    const checked = check(operatorChangeSchema, body);
    const found = {
      ...(checked.ok ? {} : checked.errors),
      ...(!now && date === '' && { effectiveDate: 'Choose the date' }),
    };
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    void onSave(body, now ? 'Operator changed.' : 'Operator change scheduled.');
  }
  return (
    <Form
      title="Change the operator"
      description="Choose no operator to remove it. If the machine is at the operator's site, choose where it moves."
      label={now ? 'Change now' : 'Schedule change'}
      busy={busy}
      onSubmit={submit}
      onCancel={onCancel}
    >
      <TextField
        label="Find customer"
        name="findOperator"
        type="search"
        value={find}
        onChange={setFind}
      />
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        <SelectField
          label="New operator"
          name="operatorCustomerId"
          value={operator}
          onChange={setOperator}
          options={[
            { value: '', label: 'No operator' },
            ...customers.map((c) => ({ value: c.id, label: c.display_name })),
          ]}
          {...err('operatorCustomerId')}
        />
        <SelectField
          label="Site"
          name="siteId"
          value={siteId}
          onChange={setSiteId}
          options={[
            { value: '', label: 'Keep the current site' },
            ...sites.map((s) => ({ value: s.id, label: s.name })),
          ]}
          {...err('siteId')}
        />
      </SimpleGrid>
      <WhenFields
        now={now}
        date={date}
        onNow={setNow}
        onDate={setDate}
        {...(errors['effectiveDate'] !== undefined && { error: errors['effectiveDate'] })}
      />
      <TextField
        label="Reason"
        name="reason"
        value={reason}
        onChange={setReason}
        {...err('reason')}
      />
    </Form>
  );
}

function PayerForm({
  machine: m,
  busy,
  onCancel,
  onSave,
}: {
  machine: MachineDetail;
  busy: boolean;
  onCancel: () => void;
  onSave: (body: Record<string, unknown>) => Promise<void>;
}) {
  const [payer, setPayer] = useState<'owner' | 'operator'>(
    m.payingCustomer.kind === 'owner' ? 'operator' : 'owner',
  );
  const [reason, setReason] = useState('');
  const { setErrors, err } = useErrors();
  function submit() {
    const body = { version: m.version, payingCustomer: payer, reason: reason.trim() };
    const checked = check(payingCustomerSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    if (checked.ok) void onSave(body);
  }
  return (
    <Form
      title="Change who pays"
      description="The owner or the operator pays for service. The change applies now."
      label="Change payer"
      busy={busy}
      onSubmit={submit}
      onCancel={onCancel}
    >
      {m.operator === null && (
        <Notice tone="info">The machine has no operator, so the owner pays.</Notice>
      )}
      <SelectField
        label="Who pays for service"
        name="payingCustomer"
        value={payer}
        onChange={(v) => setPayer(v as 'owner' | 'operator')}
        options={[
          { value: 'owner', label: `The owner (${m.owner.name})` },
          ...(m.operator
            ? [{ value: 'operator', label: `The operator (${m.operator.name})` }]
            : []),
        ]}
        {...err('payingCustomer')}
      />
      <TextField
        label="Reason"
        name="reason"
        value={reason}
        onChange={setReason}
        {...err('reason')}
      />
    </Form>
  );
}

// --- distributor -------------------------------------------------------------------------------

export function DistributorPanel({
  machine: m,
  act,
  busy,
}: {
  machine: MachineDetail;
  act: Act;
  busy: string | undefined;
}) {
  const [editing, setEditing] = useState(false);
  const [distributors, setDistributors] = useState<{ id: string; name: string; status: string }[]>(
    [],
  );
  const [chosen, setChosen] = useState(m.servicingDistributor?.id ?? '');
  const [reason, setReason] = useState('');
  const { setErrors, err } = useErrors();
  useEffect(() => {
    if (!editing) return;
    api<{ id: string; name: string; status: string }[]>('GET', '/distributors')
      .then((all) => setDistributors(all.filter((d) => d.status === 'active')))
      .catch(() => setDistributors([]));
  }, [editing]);
  function submit() {
    const body = { version: m.version, distributorId: orNull(chosen), reason: reason.trim() };
    const checked = check(distributorChangeSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) return;
    void act(
      'distributor',
      () => api('POST', `/machines/${m.id}/distributor`, body),
      'Servicing distributor changed. The previous one no longer sees this machine.',
    ).then((ok) => ok && setEditing(false));
  }
  if (editing) {
    return (
      <Form
        title="Change the servicing distributor"
        description="The change applies now: the previous distributor loses access at once."
        label="Change distributor"
        busy={busy === 'distributor'}
        onSubmit={submit}
        onCancel={() => setEditing(false)}
      >
        <SelectField
          label="Servicing distributor"
          name="distributorId"
          value={chosen}
          onChange={setChosen}
          options={[
            { value: '', label: 'None: your own team' },
            ...distributors.map((d) => ({ value: d.id, label: d.name })),
          ]}
          {...err('distributorId')}
        />
        <TextField
          label="Reason"
          name="reason"
          value={reason}
          onChange={setReason}
          {...err('reason')}
        />
      </Form>
    );
  }
  return (
    <Panel title="Servicing distributor">
      <Group justify="space-between" wrap="wrap">
        <BodyText>{m.servicingDistributor?.name ?? 'Your own team'}</BodyText>
        {m.canTransfer && (
          <Button variant="secondary" onClick={() => setEditing(true)}>
            Change distributor
          </Button>
        )}
      </Group>
    </Panel>
  );
}

// --- replace and retire ------------------------------------------------------------------------

export function EndOfServicePanel({
  machine: m,
  act,
  busy,
}: {
  machine: MachineDetail;
  act: Act;
  busy: string | undefined;
}) {
  const navigate = useNavigate();
  const [mode, setMode] = useState<'replace' | 'retire' | undefined>();
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [serial, setSerial] = useState('');
  const [siteId, setSiteId] = useState(m.site.id);
  const [newId] = useState(() => crypto.randomUUID());
  const sites = useSites([m.owner.id, m.operator?.id ?? '']);
  const { setErrors, err } = useErrors();

  if (m.lifecycleStatus === 'retired' || m.lifecycleStatus === 'replaced') {
    return (
      <Panel title={m.lifecycleStatus === 'retired' ? 'Retired' : 'Replaced'}>
        <BodyText>
          {m.lifecycleStatus === 'retired'
            ? `Retired on ${m.retirementDate ?? ''}. The machine is read-only; its history stays.`
            : 'This machine was replaced. It is read-only; its history stays.'}
        </BodyText>
        {m.replacedBy && <Link to={`/machines/${m.replacedBy}`}>Open the new machine</Link>}
      </Panel>
    );
  }
  if (!m.canTransfer) return null;

  function retire() {
    const body = { version: m.version, retirementDate: date, reason: reason.trim() };
    const checked = check(retireSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) return;
    void act('retire', () => api('POST', `/machines/${m.id}/retire`, body), 'Machine retired.');
  }

  function replace() {
    const body = {
      version: m.version,
      reason: reason.trim(),
      machine: {
        id: newId,
        modelId: m.model.id,
        serial: orNull(serial),
        customerId: m.owner.id,
        ...(m.operator && { operatorCustomerId: m.operator.id }),
        siteId,
        payingCustomer: m.payingCustomer.kind,
        servicingDistributorId: m.servicingDistributor?.id ?? null,
      },
    };
    const checked = check(replaceSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) return;
    void act(
      'replace',
      () => api('POST', `/machines/${m.id}/replace`, body),
      'Machine replaced.',
    ).then(
      (ok) =>
        ok &&
        void navigate(`/machines/${newId}`, {
          state: { notice: 'New machine registered as the replacement.' },
        }),
    );
  }

  if (mode === 'retire') {
    return (
      <Form
        title="Retire this machine"
        description="The machine becomes read-only, its distributor link ends, its QR label stops working, and its serial stays taken. Its history stays."
        label="Retire machine"
        busy={busy === 'retire'}
        onSubmit={retire}
        onCancel={() => setMode(undefined)}
      >
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <TextField
            label="Retirement date"
            name="retirementDate"
            type="date"
            value={date}
            onChange={setDate}
            {...err('retirementDate')}
          />
          <TextField
            label="Reason"
            name="reason"
            value={reason}
            onChange={setReason}
            {...err('reason')}
          />
        </SimpleGrid>
      </Form>
    );
  }
  if (mode === 'replace') {
    return (
      <Form
        title="Replace this machine"
        description="Registers the new machine with this one's model, owner, site and distributor, links both, and retires this one as replaced. Its QR label stops working."
        label="Replace machine"
        busy={busy === 'replace'}
        onSubmit={replace}
        onCancel={() => setMode(undefined)}
      >
        <SimpleGrid cols={{ base: 1, sm: 2 }}>
          <TextField
            label="New machine's serial number"
            name="newSerial"
            value={serial}
            onChange={setSerial}
            {...err('machine.serial')}
          />
          <SelectField
            label="Site"
            name="newSiteId"
            value={siteId}
            onChange={setSiteId}
            options={sites.map((s) => ({ value: s.id, label: s.name }))}
            {...err('machine.siteId')}
          />
        </SimpleGrid>
        <TextField
          label="Reason"
          name="reason"
          value={reason}
          onChange={setReason}
          {...err('reason')}
        />
      </Form>
    );
  }
  return (
    <Panel
      title="End of service"
      description="Replace or retire this machine. Both keep its history."
    >
      <Group justify="flex-end" gap="xs">
        <Button variant="secondary" onClick={() => setMode('replace')}>
          Replace
        </Button>
        <Button variant="secondary" onClick={() => setMode('retire')}>
          Retire
        </Button>
      </Group>
    </Panel>
  );
}

// --- changes to review -------------------------------------------------------------------------

export function ChangesToReviewPage() {
  const [items, setItems] = useState<OwnershipChange[] | undefined>();
  const [error, setError] = useState<string | undefined>();
  useEffect(() => {
    api<{ items: OwnershipChange[] }>('GET', '/ownership-changes?status=needs_review&pageSize=100')
      .then((r) => setItems(r.items))
      .catch((caught: unknown) => setError(describeError(caught)));
  }, []);
  return (
    <Stack gap="lg" maw={1000}>
      <PageHeader
        title="Changes to review"
        description="Scheduled ownership changes that could not apply because the machine changed after they were scheduled. They were cancelled and will never apply. Open the machine and schedule a new change if it is still right."
      />
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {items?.length === 0 && (
        <Panel>
          <BodyText>Nothing to review.</BodyText>
        </Panel>
      )}
      <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {items?.map((c) => (
          <li key={c.id} data-review={c.serial ?? c.machineId}>
            <Panel>
              <Group justify="space-between" wrap="wrap" gap="sm">
                <Stack gap={2}>
                  <Group gap="xs">
                    <BodyText>{c.serial || 'Machine'}</BodyText>
                    <StatusBadge status="change_needs_review" />
                  </Group>
                  <BodyText size="sm">{changeText(c)}</BodyText>
                  <BodyText dimmed size="sm">
                    {`${c.review ?? ''} · was due ${dayOf(c.effectiveAt)}`}
                  </BodyText>
                </Stack>
                <Link to={`/machines/${c.machineId}`}>Open machine</Link>
              </Group>
            </Panel>
          </li>
        ))}
      </Stack>
    </Stack>
  );
}

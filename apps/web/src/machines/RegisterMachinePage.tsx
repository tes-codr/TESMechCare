import { Group, SimpleGrid, Stack } from '@mantine/core';
import { CONNECTIVITY_MODES, newMachineSchema } from '@machinecare/shared';
import { type FormEvent, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { ApiError, api, describeError } from '../access/api';
import { useSession } from '../access/session';
import {
  BodyText,
  Button,
  CheckboxField,
  Notice,
  PageHeader,
  Panel,
  SelectField,
  TextField,
} from '../components';
import { type Component, type Model, modelName } from '../catalogue/catalogue';
import type { CustomerDetail, CustomerSummary } from '../customers/customers';
import { check } from '../forms/validate';
import { myKind } from '../people/people';
import { CONNECTIVITY_LABEL, orNull, serialOwner } from './machines';

// Register machine (M2-6): model, serial (or why there is none), owner and site, dates,
// configuration and components, saved together. The ID is made when the form opens, so a double
// click registers one machine; it is the permanent Machine ID. Known data is filled in: the
// model's components, and the owner's first site. A distributor's machine waits for approval.

interface Distributor {
  id: string;
  name: string;
  status: string;
}
interface FittedComponent {
  id: string;
  componentId: string | null;
  name: string;
  serial: string;
  fitted: boolean;
}

const newRow = () => ({ key: crypto.randomUUID(), name: '', value: '' });

export function RegisterMachinePage() {
  const { me } = useSession();
  const navigate = useNavigate();
  const isDistributor = myKind(me) === 'distributor';
  const [id] = useState(() => crypto.randomUUID());
  const [models, setModels] = useState<Model[]>([]);
  const [customers, setCustomers] = useState<CustomerSummary[]>([]);
  const [distributors, setDistributors] = useState<Distributor[]>([]);
  const [find, setFind] = useState('');
  const [form, setForm] = useState({
    modelId: '',
    serial: '',
    noSerial: false,
    reason: '',
    customerId: '',
    hasOperator: false,
    operatorId: '',
    siteId: '',
    paying: 'owner' as 'owner' | 'operator',
    manufactureDate: '',
    deliveryDate: '',
    installationDate: '',
    activationDate: '',
    connectivity: 'not_configured',
    commercialRefs: '',
    servicing: '',
    selling: '',
  });
  const [sites, setSites] = useState<{ id: string; name: string; customer: string }[]>([]);
  const [components, setComponents] = useState<FittedComponent[]>([]);
  const [config, setConfig] = useState(() => [newRow()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<{ text: string; machineId: string | null } | undefined>();
  const [busy, setBusy] = useState(false);
  const set =
    <K extends keyof typeof form>(key: K) =>
    (value: (typeof form)[K]) =>
      setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => {
    api<Model[]>('GET', '/models')
      .then(setModels)
      .catch((caught: unknown) => setError({ text: describeError(caught), machineId: null }));
    if (!isDistributor && me.permissions.includes('distributors.view')) {
      api<Distributor[]>('GET', '/distributors')
        .then((all) => setDistributors(all.filter((d) => d.status === 'active')))
        .catch(() => setDistributors([]));
    }
  }, [isDistributor, me.permissions]);

  useEffect(() => {
    const query = new URLSearchParams({ status: 'active', pageSize: '100' });
    if (find.trim() !== '') query.set('search', find.trim());
    const timer = setTimeout(() => {
      api<{ items: CustomerSummary[] }>('GET', `/customers?${query.toString()}`)
        .then((r) => setCustomers(r.items))
        .catch((caught: unknown) => setError({ text: describeError(caught), machineId: null }));
    }, 250);
    return () => clearTimeout(timer);
  }, [find]);

  // The model's components are filled in, ready to tick off.
  useEffect(() => {
    if (form.modelId === '') return setComponents([]);
    api<Model & { components: Component[] }>('GET', `/models/${form.modelId}`)
      .then((m) =>
        setComponents(
          m.components
            .filter((c) => c.active)
            .map((c) => ({
              id: crypto.randomUUID(),
              componentId: c.id,
              name: c.name,
              serial: '',
              fitted: true,
            })),
        ),
      )
      .catch(() => setComponents([]));
  }, [form.modelId]);

  // Sites of the owner and of the operator; the owner's first site is chosen for you.
  const operatorId = form.hasOperator ? form.operatorId : '';
  useEffect(() => {
    const ids = [form.customerId, operatorId].filter((c) => c !== '');
    if (ids.length === 0) return setSites([]);
    Promise.all(ids.map((c) => api<CustomerDetail>('GET', `/customers/${c}`)))
      .then((found) => {
        const all = found.flatMap((c) =>
          c.sites
            .filter((s) => s.status === 'active')
            .map((s) => ({ id: s.id, name: s.name, customer: c.display_name })),
        );
        setSites(all);
        setForm((f) =>
          all.some((s) => s.id === f.siteId) ? f : { ...f, siteId: all[0]?.id ?? '' },
        );
      })
      .catch((caught: unknown) => setError({ text: describeError(caught), machineId: null }));
  }, [form.customerId, operatorId]);

  const customerOptions = useMemo(
    () => customers.map((c) => ({ value: c.id, label: c.display_name })),
    [customers],
  );

  async function submit(event: FormEvent) {
    event.preventDefault();
    const entries = config.filter((r) => r.name.trim() !== '' || r.value.trim() !== '');
    const body = {
      id,
      modelId: form.modelId,
      serial: form.noSerial ? null : orNull(form.serial),
      serialMissingReason: form.noSerial ? orNull(form.reason) : null,
      customerId: form.customerId,
      operatorCustomerId: operatorId === '' ? null : operatorId,
      siteId: form.siteId,
      payingCustomer: operatorId === '' ? 'owner' : form.paying,
      manufactureDate: orNull(form.manufactureDate),
      deliveryDate: orNull(form.deliveryDate),
      installationDate: orNull(form.installationDate),
      activationDate: orNull(form.activationDate),
      connectivityMode: form.connectivity,
      commercialRefs: orNull(form.commercialRefs),
      ...(!isDistributor && {
        servicingDistributorId: orNull(form.servicing),
        sellingDistributorId: orNull(form.selling),
      }),
      configuration: entries.map((r) => ({ name: r.name.trim(), value: r.value.trim() })),
      components: components
        .filter((c) => c.fitted)
        .map((c) => ({
          id: c.id,
          componentId: c.componentId,
          name: c.name.trim(),
          serial: orNull(c.serial),
        })),
    };
    // The same schema the API uses (@machinecare/shared).
    const checked = check(newMachineSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    setError(
      checked.ok
        ? undefined
        : {
            text: 'Some details are missing or not valid. Check the highlighted fields.',
            machineId: null,
          },
    );
    if (!checked.ok) return;
    setBusy(true);
    try {
      await api('POST', '/machines', body);
      void navigate(`/machines/${id}`, {
        state: {
          notice: isDistributor
            ? 'Machine registered. It waits for the manufacturer’s approval.'
            : 'Machine registered.',
        },
      });
    } catch (caught) {
      const taken = caught instanceof ApiError ? serialOwner(caught.details) : null;
      setError({ text: describeError(caught), machineId: taken });
      if (caught instanceof ApiError && caught.code === 'CONFLICT') {
        setErrors({ serial: caught.message });
      }
      setBusy(false);
    }
  }

  const err = (key: string) => (errors[key] !== undefined ? { error: errors[key] } : {});
  const setComponent = (i: number, change: Partial<FittedComponent>) =>
    setComponents((all) => all.map((c, j) => (j === i ? { ...c, ...change } : c)));
  return (
    <Stack gap="lg" maw={860}>
      <PageHeader
        title="Register machine"
        description={
          isDistributor
            ? 'A machine you sold or service. It waits for the manufacturer’s approval before contracts or service work can use it.'
            : 'The machine, its owner and site, its dates, configuration and components. Everything is saved together.'
        }
      />
      {error !== undefined && (
        <Notice tone="error">
          {error.text}
          {error.machineId !== null && (
            <>
              {' '}
              <Link to={`/machines/${error.machineId}`}>Open that machine</Link>
            </>
          )}
        </Notice>
      )}
      <form onSubmit={(event) => void submit(event)} noValidate aria-label="Register machine">
        <Stack gap="lg">
          <Panel title="Machine">
            <Stack gap="sm">
              <SelectField
                label="Model"
                name="modelId"
                value={form.modelId}
                onChange={set('modelId')}
                required
                options={[
                  { value: '', label: 'Choose a model' },
                  ...models.map((m) => ({
                    value: m.id,
                    label: `${modelName(m)} · ${m.manufacturer_name}`,
                  })),
                ]}
                {...err('modelId')}
              />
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
                  placeholder="Plate missing, not yet assigned…"
                  required
                  {...err('serial')}
                />
              ) : (
                <TextField
                  label="Serial number"
                  name="serial"
                  value={form.serial}
                  onChange={set('serial')}
                  description="Spaces and capital letters do not matter when serials are compared."
                  required
                  {...err('serial')}
                />
              )}
            </Stack>
          </Panel>

          <Panel title="Owner and site">
            <Stack gap="sm">
              <TextField
                label="Find customer"
                name="findCustomer"
                type="search"
                value={find}
                onChange={setFind}
                placeholder="Name, GSTIN or city"
              />
              <SelectField
                label="Owner"
                name="customerId"
                value={form.customerId}
                onChange={set('customerId')}
                required
                options={[{ value: '', label: 'Choose the owner' }, ...customerOptions]}
                {...err('customerId')}
              />
              <CheckboxField
                label="Another customer operates it"
                name="hasOperator"
                checked={form.hasOperator}
                onChange={set('hasOperator')}
              />
              {form.hasOperator && (
                <SimpleGrid cols={{ base: 1, sm: 2 }}>
                  <SelectField
                    label="Operator"
                    name="operatorCustomerId"
                    value={form.operatorId}
                    onChange={set('operatorId')}
                    options={[
                      { value: '', label: 'Choose the operator' },
                      ...customerOptions.filter((c) => c.value !== form.customerId),
                    ]}
                    {...err('operatorCustomerId')}
                  />
                  <SelectField
                    label="Who pays for service"
                    name="payingCustomer"
                    value={form.paying}
                    onChange={(v) => set('paying')(v as 'owner' | 'operator')}
                    options={[
                      { value: 'owner', label: 'The owner' },
                      { value: 'operator', label: 'The operator' },
                    ]}
                    {...err('payingCustomer')}
                  />
                </SimpleGrid>
              )}
              <SelectField
                label="Site"
                name="siteId"
                value={form.siteId}
                onChange={set('siteId')}
                required
                description="A site of the owner, or of the operator."
                options={[
                  {
                    value: '',
                    label: sites.length === 0 ? 'Choose the owner first' : 'Choose a site',
                  },
                  ...sites.map((s) => ({ value: s.id, label: `${s.name} (${s.customer})` })),
                ]}
                {...err('siteId')}
              />
            </Stack>
          </Panel>

          <Panel title="Dates">
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <TextField
                label="Manufactured"
                name="manufactureDate"
                type="date"
                value={form.manufactureDate}
                onChange={set('manufactureDate')}
                {...err('manufactureDate')}
              />
              <TextField
                label="Delivered"
                name="deliveryDate"
                type="date"
                value={form.deliveryDate}
                onChange={set('deliveryDate')}
                {...err('deliveryDate')}
              />
              <TextField
                label="Installed"
                name="installationDate"
                type="date"
                value={form.installationDate}
                onChange={set('installationDate')}
                {...err('installationDate')}
              />
              <TextField
                label="Activated"
                name="activationDate"
                type="date"
                value={form.activationDate}
                onChange={set('activationDate')}
                {...err('activationDate')}
              />
            </SimpleGrid>
          </Panel>

          <Panel title="Sales and service">
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              {!isDistributor && (
                <>
                  <SelectField
                    label="Servicing distributor"
                    name="servicingDistributorId"
                    value={form.servicing}
                    onChange={set('servicing')}
                    description="Gets access to this machine."
                    options={[
                      { value: '', label: 'None: your own team' },
                      ...distributors.map((d) => ({ value: d.id, label: d.name })),
                    ]}
                  />
                  <SelectField
                    label="Selling distributor"
                    name="sellingDistributorId"
                    value={form.selling}
                    onChange={set('selling')}
                    description="A record only; gives no access."
                    options={[
                      { value: '', label: 'Not recorded' },
                      ...distributors.map((d) => ({ value: d.id, label: d.name })),
                    ]}
                  />
                </>
              )}
              <TextField
                label="Invoice or order reference"
                name="commercialRefs"
                value={form.commercialRefs}
                onChange={set('commercialRefs')}
              />
              <SelectField
                label="Connectivity"
                name="connectivityMode"
                value={form.connectivity}
                onChange={set('connectivity')}
                options={CONNECTIVITY_MODES.map((c) => ({
                  value: c,
                  label: CONNECTIVITY_LABEL[c] ?? c,
                }))}
              />
            </SimpleGrid>
          </Panel>

          <Panel
            title="Components"
            description="The model's components are listed. Untick any that are not fitted, and add serials."
          >
            <Stack gap="xs">
              {components.length === 0 && (
                <BodyText dimmed>
                  {form.modelId === '' ? 'Choose a model first.' : 'This model has no components.'}
                </BodyText>
              )}
              {components.map((c, i) => (
                <SimpleGrid key={c.id} cols={{ base: 1, sm: 2 }}>
                  <CheckboxField
                    label={c.name}
                    name={`component-${i}`}
                    checked={c.fitted}
                    onChange={(fitted) => setComponent(i, { fitted })}
                  />
                  {c.fitted && (
                    <TextField
                      label={`${c.name} serial`}
                      name={`componentSerial-${i}`}
                      value={c.serial}
                      onChange={(serial) => setComponent(i, { serial })}
                    />
                  )}
                </SimpleGrid>
              ))}
            </Stack>
          </Panel>

          <Panel
            title="Configuration"
            description="Accessories, firmware and software versions, as a name and a value."
          >
            <Stack gap="xs">
              {config.map((row, i) => (
                <SimpleGrid key={row.key} cols={{ base: 1, sm: 2 }}>
                  <TextField
                    label="Name"
                    name={`configName-${i}`}
                    value={row.name}
                    placeholder="Firmware"
                    onChange={(name) =>
                      setConfig((all) => all.map((r, j) => (j === i ? { ...r, name } : r)))
                    }
                    {...err(`configuration.${i}.name`)}
                  />
                  <TextField
                    label="Value"
                    name={`configValue-${i}`}
                    value={row.value}
                    placeholder="4.2.1"
                    onChange={(value) =>
                      setConfig((all) => all.map((r, j) => (j === i ? { ...r, value } : r)))
                    }
                    {...err(`configuration.${i}.value`)}
                  />
                </SimpleGrid>
              ))}
              <Group>
                <Button variant="secondary" onClick={() => setConfig((all) => [...all, newRow()])}>
                  Add another
                </Button>
              </Group>
            </Stack>
          </Panel>

          <Group justify="flex-end">
            <Button variant="secondary" onClick={() => void navigate('/machines')}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Register machine
            </Button>
          </Group>
        </Stack>
      </form>
    </Stack>
  );
}

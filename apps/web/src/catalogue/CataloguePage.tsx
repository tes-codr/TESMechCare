import { Group, SimpleGrid, Stack } from '@mantine/core';
import {
  newManufacturerSchema,
  newModelSchema,
  newReadingParameterSchema,
} from '@machinecare/shared';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, describeError } from '../access/api';
import { useSession } from '../access/session';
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
import { check } from '../forms/validate';
import { type Manufacturer, type Model, type ReadingParameter, modelName } from './catalogue';

// Catalogue (M2-3): the manufacturers whose machines you look after (your own brand first),
// their models with components, and the readings people record. Staff and distributor users
// see it; only the administrator changes it. Nothing is deleted: records are made inactive,
// and an inactive model keeps its machines.

type Tab = 'models' | 'manufacturers' | 'readings';
type Message = { tone: 'success' | 'error'; text: string } | undefined;

function Feedback({ message }: { message: Message }) {
  return message === undefined ? null : <Notice tone={message.tone}>{message.text}</Notice>;
}

const err = (errors: Record<string, string>, key: string) =>
  errors[key] !== undefined ? { error: errors[key] } : {};

function ModelsTab({ canManage, makers }: { canManage: boolean; makers: Manufacturer[] }) {
  const navigate = useNavigate();
  const [models, setModels] = useState<Model[] | undefined>();
  const [showInactive, setShowInactive] = useState(false);
  // A new model opens its own page after saving, so one ID per visit to this tab is enough.
  const [id] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({ manufacturerId: '', family: '', model: '', variant: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState(false);
  const active = makers.filter((m) => m.active);
  const manufacturerId = form.manufacturerId || (active[0]?.id ?? '');

  const load = useCallback(async () => {
    try {
      setModels(await api<Model[]>('GET', `/models?includeInactive=${String(showInactive)}`));
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    }
  }, [showInactive]);

  useEffect(() => {
    void load();
  }, [load]);

  async function add(event: FormEvent) {
    event.preventDefault();
    const body = {
      id,
      manufacturerId,
      model: form.model.trim(),
      family: form.family.trim() || null,
      variant: form.variant.trim() || null,
    };
    const checked = check(newModelSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    setMessage(undefined);
    if (!checked.ok) return;
    setBusy(true);
    try {
      await api('POST', '/models', body);
      void navigate(`/catalogue/models/${id}`, {
        state: { notice: `${modelName(body)} added. Add its components below.` },
      });
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
      setBusy(false);
    }
  }

  return (
    <Stack gap="md">
      <Feedback message={message} />
      <Group justify="space-between">
        <CheckboxField
          name="showInactive"
          label="Show inactive models"
          checked={showInactive}
          onChange={setShowInactive}
        />
      </Group>
      {models === undefined && <BodyText dimmed>Loading…</BodyText>}
      {models?.length === 0 && (
        <Panel>
          <BodyText>No models yet.</BodyText>
        </Panel>
      )}
      <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {models?.map((m) => (
          <li key={m.id} data-model={modelName(m)}>
            <Panel>
              <Group justify="space-between" wrap="wrap" gap="sm">
                <Stack gap={2}>
                  <Group gap="xs">
                    <BodyText>{modelName(m)}</BodyText>
                    {!m.active && <StatusBadge status="inactive" />}
                  </Group>
                  <BodyText dimmed size="sm">
                    {`${m.manufacturer_name} · ${m.machines} ${m.machines === 1 ? 'machine' : 'machines'}`}
                  </BodyText>
                </Stack>
                <Button
                  variant="secondary"
                  onClick={() => void navigate(`/catalogue/models/${m.id}`)}
                >
                  Open
                </Button>
              </Group>
            </Panel>
          </li>
        ))}
      </Stack>
      {canManage && (
        <Panel
          title="Add model"
          description="Family and variant are optional, such as Packaging · PX-200 · Mk II."
        >
          <form onSubmit={(event) => void add(event)} noValidate aria-label="Add model">
            <Stack gap="md">
              <SelectField
                label="Manufacturer"
                name="manufacturerId"
                value={manufacturerId}
                onChange={(v) => setForm((f) => ({ ...f, manufacturerId: v }))}
                options={active.map((m) => ({
                  value: m.id,
                  label: m.is_own_brand ? `${m.name} (own brand)` : m.name,
                }))}
                {...err(errors, 'manufacturerId')}
              />
              <SimpleGrid cols={{ base: 1, sm: 3 }}>
                <TextField
                  label="Family"
                  name="family"
                  value={form.family}
                  onChange={(v) => setForm((f) => ({ ...f, family: v }))}
                />
                <TextField
                  label="Model"
                  name="model"
                  value={form.model}
                  onChange={(v) => setForm((f) => ({ ...f, model: v }))}
                  required
                  {...err(errors, 'model')}
                />
                <TextField
                  label="Variant"
                  name="variant"
                  value={form.variant}
                  onChange={(v) => setForm((f) => ({ ...f, variant: v }))}
                />
              </SimpleGrid>
              <Group justify="flex-end">
                <Button type="submit" loading={busy}>
                  Add model
                </Button>
              </Group>
            </Stack>
          </form>
        </Panel>
      )}
    </Stack>
  );
}

function ManufacturersTab({
  canManage,
  makers,
  onChanged,
}: {
  canManage: boolean;
  makers: Manufacturer[];
  onChanged: () => Promise<void>;
}) {
  const [id, setId] = useState(() => crypto.randomUUID());
  const [name, setName] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState<string | undefined>();

  async function add(event: FormEvent) {
    event.preventDefault();
    const body = { id, name: name.trim() };
    const checked = check(newManufacturerSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    setMessage(undefined);
    if (!checked.ok) return;
    setBusy('add');
    try {
      await api('POST', '/manufacturers', body);
      setName('');
      setId(crypto.randomUUID());
      await onChanged();
      setMessage({ tone: 'success', text: `${body.name} added.` });
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  async function toggle(m: Manufacturer) {
    setBusy(m.id);
    setMessage(undefined);
    try {
      await api('PATCH', `/manufacturers/${m.id}`, { version: m.version, active: !m.active });
      await onChanged();
      setMessage({
        tone: 'success',
        text: `${m.name} is now ${m.active ? 'inactive' : 'active'}.`,
      });
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <Stack gap="md">
      <Feedback message={message} />
      <Panel>
        <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {makers.map((m) => (
            <Group
              key={m.id}
              component="li"
              justify="space-between"
              wrap="wrap"
              gap="xs"
              data-manufacturer={m.name}
            >
              <Stack gap={0}>
                <Group gap="xs">
                  <BodyText>{m.name}</BodyText>
                  {m.is_own_brand && (
                    <BodyText dimmed size="sm">
                      Own brand
                    </BodyText>
                  )}
                  {!m.active && <StatusBadge status="inactive" />}
                </Group>
                <BodyText
                  dimmed
                  size="sm"
                >{`${m.models} ${m.models === 1 ? 'model' : 'models'}`}</BodyText>
              </Stack>
              {canManage && !m.is_own_brand && (
                <Button variant="secondary" loading={busy === m.id} onClick={() => void toggle(m)}>
                  {m.active ? 'Make inactive' : 'Make active'}
                </Button>
              )}
            </Group>
          ))}
        </Stack>
      </Panel>
      {canManage && (
        <Panel title="Add manufacturer" description="Other makes whose machines you service.">
          <form onSubmit={(event) => void add(event)} noValidate aria-label="Add manufacturer">
            <Group align="flex-end" wrap="wrap">
              <TextField
                label="Name"
                name="manufacturerName"
                value={name}
                onChange={setName}
                required
                {...err(errors, 'name')}
              />
              <Button type="submit" loading={busy === 'add'}>
                Add manufacturer
              </Button>
            </Group>
          </form>
        </Panel>
      )}
    </Stack>
  );
}

function ReadingsTab({ canManage }: { canManage: boolean }) {
  const [params, setParams] = useState<ReadingParameter[] | undefined>();
  const [models, setModels] = useState<Model[]>([]);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({
    code: '',
    name: '',
    unit: '',
    modelId: '',
    increasing: false,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setParams(await api<ReadingParameter[]>('GET', '/reading-parameters'));
      setModels(await api<Model[]>('GET', '/models'));
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function add(event: FormEvent) {
    event.preventDefault();
    const body = {
      id,
      code: form.code.trim(),
      name: form.name.trim(),
      unit: form.unit.trim(),
      modelId: form.modelId || null,
      increasing: form.increasing,
    };
    const checked = check(newReadingParameterSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    setMessage(undefined);
    if (!checked.ok) return;
    setBusy(true);
    try {
      await api('POST', '/reading-parameters', body);
      setForm({ code: '', name: '', unit: '', modelId: '', increasing: false });
      setId(crypto.randomUUID());
      await load();
      setMessage({ tone: 'success', text: `${body.name} added.` });
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack gap="md">
      <Feedback message={message} />
      <Panel>
        <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {params?.map((p) => (
            <Group
              key={p.id}
              component="li"
              justify="space-between"
              wrap="wrap"
              gap="xs"
              data-parameter={p.code}
            >
              <Stack gap={0}>
                <BodyText>{`${p.name} (${p.unit})`}</BodyText>
                <BodyText dimmed size="sm">
                  {[
                    p.model_name ? `Only ${p.model_name}` : 'Every model',
                    p.increasing ? 'Only goes up' : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </BodyText>
              </Stack>
              {!p.active && <StatusBadge status="inactive" />}
            </Group>
          ))}
        </Stack>
      </Panel>
      {canManage && (
        <Panel
          title="Add reading"
          description="Something engineers or customers read from the machine, such as a counter or a pressure."
        >
          <form onSubmit={(event) => void add(event)} noValidate aria-label="Add reading">
            <Stack gap="md">
              <SimpleGrid cols={{ base: 1, sm: 3 }}>
                <TextField
                  label="Name"
                  name="paramName"
                  value={form.name}
                  onChange={(v) => setForm((f) => ({ ...f, name: v }))}
                  required
                  {...err(errors, 'name')}
                />
                <TextField
                  label="Code"
                  name="code"
                  value={form.code}
                  onChange={(v) => setForm((f) => ({ ...f, code: v }))}
                  required
                  description="Such as cycle_count"
                  {...err(errors, 'code')}
                />
                <TextField
                  label="Unit"
                  name="unit"
                  value={form.unit}
                  onChange={(v) => setForm((f) => ({ ...f, unit: v }))}
                  required
                  description="Such as cycles, bar, °C"
                  {...err(errors, 'unit')}
                />
              </SimpleGrid>
              <SelectField
                label="For"
                name="modelId"
                value={form.modelId}
                onChange={(v) => setForm((f) => ({ ...f, modelId: v }))}
                options={[
                  { value: '', label: 'Every model' },
                  ...models.map((m) => ({
                    value: m.id,
                    label: `${m.manufacturer_name} · ${modelName(m)}`,
                  })),
                ]}
              />
              <CheckboxField
                name="increasing"
                label="Only goes up"
                description="A lower value than the last one is held for review, as for operating hours"
                checked={form.increasing}
                onChange={(v) => setForm((f) => ({ ...f, increasing: v }))}
              />
              <Group justify="flex-end">
                <Button type="submit" loading={busy}>
                  Add reading
                </Button>
              </Group>
            </Stack>
          </form>
        </Panel>
      )}
    </Stack>
  );
}

export function CataloguePage() {
  const { me } = useSession();
  const canManage = me.permissions.includes('catalogue.manage');
  const [tab, setTab] = useState<Tab>('models');
  const [makers, setMakers] = useState<Manufacturer[] | undefined>();
  const [error, setError] = useState<string | undefined>();

  const loadMakers = useCallback(async () => {
    try {
      setMakers(await api<Manufacturer[]>('GET', '/manufacturers'));
    } catch (caught) {
      setError(describeError(caught));
    }
  }, []);

  useEffect(() => {
    void loadMakers();
  }, [loadMakers]);

  const tabs: [Tab, string][] = [
    ['models', 'Models'],
    ['manufacturers', 'Manufacturers'],
    ['readings', 'Readings'],
  ];
  return (
    <Stack gap="lg" maw={960}>
      <PageHeader
        title="Catalogue"
        description={
          canManage
            ? 'The machines you look after: manufacturers, models with their components, and the readings people record.'
            : 'The machines this organisation looks after. Only the administrator changes the catalogue.'
        }
      />
      <Group gap="xs">
        {tabs.map(([key, label]) => (
          <Button
            key={key}
            variant={tab === key ? 'primary' : 'secondary'}
            onClick={() => setTab(key)}
          >
            {label}
          </Button>
        ))}
      </Group>
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {makers === undefined && error === undefined && <BodyText dimmed>Loading…</BodyText>}
      {makers !== undefined && tab === 'models' && (
        <ModelsTab canManage={canManage} makers={makers} />
      )}
      {makers !== undefined && tab === 'manufacturers' && (
        <ManufacturersTab canManage={canManage} makers={makers} onChanged={loadMakers} />
      )}
      {tab === 'readings' && <ReadingsTab canManage={canManage} />}
    </Stack>
  );
}

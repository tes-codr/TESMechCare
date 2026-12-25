import { Group, SimpleGrid, Stack } from '@mantine/core';
import { modelPatchSchema, newComponentSchema } from '@machinecare/shared';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { api, describeError } from '../access/api';
import { useSession } from '../access/session';
import { BodyText, Button, Notice, PageHeader, Panel, StatusBadge, TextField } from '../components';
import { DocumentsPanel } from '../files/DocumentsPanel';
import { check } from '../forms/validate';
import { type Component, type Model, modelName } from './catalogue';

// One model (M2-3): its names and its flat list of components (FR-MCH-004, V1 part). Making a
// model inactive only stops new machines using it; its machines stay as they are.

type Detail = Model & { components: Component[] };
type Message = { tone: 'success' | 'error'; text: string } | undefined;

export function ModelPage() {
  const { id = '' } = useParams();
  const { me } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const canManage = me.permissions.includes('catalogue.manage');
  const [model, setModel] = useState<Detail | undefined>();
  const [form, setForm] = useState({ family: '', model: '', variant: '' });
  const [componentId, setComponentId] = useState(() => crypto.randomUUID());
  const [component, setComponent] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message>(() => {
    const notice = (location.state as { notice?: string } | null)?.notice;
    return notice === undefined ? undefined : { tone: 'success', text: notice };
  });
  const [busy, setBusy] = useState<string | undefined>();

  const load = useCallback(async () => {
    try {
      const m = await api<Detail>('GET', `/models/${id}`);
      setModel(m);
      setForm({ family: m.family ?? '', model: m.model, variant: m.variant ?? '' });
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  async function save(body: Record<string, unknown>, text: string) {
    if (!model) return;
    const patch = { version: model.version, ...body };
    const checked = check(modelPatchSchema, patch);
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) return;
    setBusy('save');
    setMessage(undefined);
    try {
      await api('PATCH', `/models/${model.id}`, patch);
      await load();
      setMessage({ tone: 'success', text });
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  async function addComponent(event: FormEvent) {
    event.preventDefault();
    const body = { id: componentId, name: component.trim() };
    const checked = check(newComponentSchema, body);
    setErrors(
      checked.ok
        ? {}
        : Object.fromEntries(Object.entries(checked.errors).map(([, v]) => ['component', v])),
    );
    if (!checked.ok) return;
    setBusy('component');
    setMessage(undefined);
    try {
      await api('POST', `/models/${id}/components`, body);
      setComponent('');
      setComponentId(crypto.randomUUID());
      await load();
      setMessage({ tone: 'success', text: `${body.name} added.` });
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  async function toggleComponent(c: Component) {
    setBusy(c.id);
    setMessage(undefined);
    try {
      await api('PATCH', `/components/${c.id}`, { version: c.version, active: !c.active });
      await load();
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  if (!model) {
    return message?.tone === 'error' ? (
      <Notice tone="error">{message.text}</Notice>
    ) : (
      <BodyText dimmed>Loading…</BodyText>
    );
  }
  const err = (key: string) => (errors[key] !== undefined ? { error: errors[key] } : {});
  return (
    <Stack gap="lg" maw={760}>
      <PageHeader
        title={modelName(model)}
        description={`${model.manufacturer_name} · ${model.machines} ${model.machines === 1 ? 'machine' : 'machines'}`}
        actions={
          <Group gap="xs">
            {!model.active && <StatusBadge status="inactive" />}
            <Button variant="secondary" onClick={() => void navigate('/catalogue')}>
              Catalogue
            </Button>
          </Group>
        }
      />
      {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
      <Panel
        title="Components"
        description="The parts of this model that are tracked, such as the motor or the gearbox."
      >
        {model.components.length === 0 && <BodyText dimmed>No components yet.</BodyText>}
        <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {model.components.map((c) => (
            <Group
              key={c.id}
              component="li"
              justify="space-between"
              wrap="wrap"
              gap="xs"
              data-component={c.name}
            >
              <Group gap="xs">
                <BodyText>{c.name}</BodyText>
                {!c.active && <StatusBadge status="inactive" />}
              </Group>
              {canManage && (
                <Button
                  variant="secondary"
                  loading={busy === c.id}
                  onClick={() => void toggleComponent(c)}
                >
                  {c.active ? 'Make inactive' : 'Make active'}
                </Button>
              )}
            </Group>
          ))}
        </Stack>
        {canManage && (
          <form
            onSubmit={(event) => void addComponent(event)}
            noValidate
            aria-label="Add component"
          >
            <Group align="flex-end" wrap="wrap">
              <TextField
                label="New component"
                name="component"
                value={component}
                onChange={setComponent}
                {...err('component')}
              />
              <Button type="submit" loading={busy === 'component'}>
                Add component
              </Button>
            </Group>
          </form>
        )}
      </Panel>
      <DocumentsPanel ownerPath={`/models/${model.id}`} canManage={canManage} />
      {canManage && (
        <Panel title="Name">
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
              {...err('model')}
            />
            <TextField
              label="Variant"
              name="variant"
              value={form.variant}
              onChange={(v) => setForm((f) => ({ ...f, variant: v }))}
            />
          </SimpleGrid>
          <Group justify="space-between" wrap="wrap">
            <Button
              variant={model.active ? 'danger' : 'primary'}
              loading={busy === 'active'}
              onClick={() =>
                void save(
                  { active: !model.active },
                  model.active ? 'Made inactive. Its machines are not changed.' : 'Made active.',
                )
              }
            >
              {model.active ? 'Make inactive' : 'Make active'}
            </Button>
            <Button
              loading={busy === 'save'}
              onClick={() =>
                void save(
                  {
                    family: form.family.trim() || null,
                    model: form.model.trim(),
                    variant: form.variant.trim() || null,
                  },
                  'Saved.',
                )
              }
            >
              Save name
            </Button>
          </Group>
        </Panel>
      )}
    </Stack>
  );
}

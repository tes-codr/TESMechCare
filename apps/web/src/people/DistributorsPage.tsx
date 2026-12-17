import { Group, SimpleGrid, Stack } from '@mantine/core';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../access/api';
import { useSession } from '../access/session';
import {
  BodyText,
  Button,
  Notice,
  PageHeader,
  Panel,
  StatusBadge,
  TextAreaField,
  TextField,
} from '../components';
import { fieldErrors } from '../platform/tenants';
import type { Distributor } from './people';

// Distributors (M1-11 rules 7 and 8): only the tenant admin adds, renames, deactivates or
// reactivates one. Deactivating stops its people's access to this organisation at their next
// click; nobody's membership changes, and reactivating gives the access back.

type Message = { tone: 'success' | 'error'; text: string } | undefined;

function AddDistributor({ onAdded }: { onAdded: (text: string) => Promise<void> }) {
  const [id, setId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({ name: '', person: '', email: '', phone: '', city: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage(undefined);
    if (form.name.trim() === '') {
      setErrors({ name: 'Enter the distributor’s name' });
      return;
    }
    const contact = Object.fromEntries(
      (['person', 'email', 'phone', 'city'] as const)
        .map((k) => [k, form[k].trim()])
        .filter(([, v]) => v !== ''),
    );
    setBusy(true);
    try {
      await api('POST', '/distributors', {
        id,
        name: form.name.trim(),
        ...(Object.keys(contact).length > 0 && { contact }),
      });
      setErrors({});
      setForm({ name: '', person: '', email: '', phone: '', city: '' });
      setId(crypto.randomUUID());
      await onAdded(`${form.name.trim()} added.`);
    } catch (caught) {
      setErrors(
        Object.fromEntries(
          Object.entries(fieldErrors(caught)).map(([k, v]) => [k.replace(/^contact\./, ''), v]),
        ),
      );
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  const err = (key: string) => (errors[key] !== undefined ? { error: errors[key] } : {});
  return (
    <Panel title="Add distributor">
      {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
      <form onSubmit={(event) => void submit(event)} noValidate aria-label="Add distributor">
        <Stack gap="md">
          <TextField
            label="Name"
            name="name"
            value={form.name}
            onChange={set('name')}
            required
            {...err('name')}
          />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextField
              label="Contact person"
              name="person"
              value={form.person}
              onChange={set('person')}
            />
            <TextField
              label="Contact email"
              name="contactEmail"
              type="email"
              value={form.email}
              onChange={set('email')}
              {...err('email')}
            />
            <TextField
              label="Contact phone"
              name="contactPhone"
              type="tel"
              value={form.phone}
              onChange={set('phone')}
            />
            <TextField label="City" name="city" value={form.city} onChange={set('city')} />
          </SimpleGrid>
          <Group justify="flex-end">
            <Button type="submit" loading={busy}>
              Add distributor
            </Button>
          </Group>
        </Stack>
      </form>
    </Panel>
  );
}

function DistributorRow({
  d,
  canManage,
  onChanged,
}: {
  d: Distributor;
  canManage: boolean;
  onChanged: (text: string) => Promise<void>;
}) {
  const [open, setOpen] = useState<'status' | 'rename' | undefined>();
  const [reason, setReason] = useState('');
  const [name, setName] = useState(d.name);
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState(false);
  const deactivate = d.status === 'active';

  async function save(body: Record<string, unknown>, text: string) {
    setBusy(true);
    setMessage(undefined);
    try {
      await api('PATCH', `/distributors/${d.id}`, { version: d.version, ...body });
      setOpen(undefined);
      setReason('');
      await onChanged(text);
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <li data-distributor={d.name}>
      <Panel>
        <Group justify="space-between" wrap="wrap" gap="sm">
          <Stack gap={2}>
            <Group gap="xs">
              <BodyText>{d.name}</BodyText>
              <StatusBadge status={d.status} />
            </Group>
            <BodyText dimmed size="sm">
              {[
                `${d.people} active ${d.people === 1 ? 'person' : 'people'}`,
                d.contact?.person,
                d.contact?.city,
              ]
                .filter(Boolean)
                .join(' · ')}
            </BodyText>
          </Stack>
          {canManage && (
            <Group gap="xs">
              <Button
                variant="secondary"
                onClick={() => setOpen(open === 'rename' ? undefined : 'rename')}
              >
                Rename
              </Button>
              <Button
                variant={deactivate ? 'danger' : 'primary'}
                onClick={() => setOpen(open === 'status' ? undefined : 'status')}
              >
                {deactivate ? 'Deactivate' : 'Reactivate'}
              </Button>
            </Group>
          )}
        </Group>
        {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
        {open === 'rename' && (
          <Group align="flex-end" wrap="wrap">
            <TextField label="New name" name={`rename-${d.id}`} value={name} onChange={setName} />
            <Button loading={busy} onClick={() => void save({ name: name.trim() }, 'Renamed.')}>
              Save name
            </Button>
          </Group>
        )}
        {open === 'status' && (
          <Stack gap="sm">
            <BodyText size="sm">
              {deactivate
                ? 'Its people lose access to your organisation at their next click. Their details and roles stay, and reactivating gives the access back.'
                : 'Its people get their access to your organisation back.'}
            </BodyText>
            <TextAreaField
              label="Reason"
              name={`reason-${d.id}`}
              value={reason}
              onChange={setReason}
              required
            />
            <Group justify="flex-end">
              <Button
                variant={deactivate ? 'danger' : 'primary'}
                loading={busy}
                disabled={reason.trim().length < 3}
                onClick={() =>
                  void save(
                    { status: deactivate ? 'inactive' : 'active', reason: reason.trim() },
                    deactivate ? `${d.name} deactivated.` : `${d.name} reactivated.`,
                  )
                }
              >
                {deactivate ? 'Deactivate distributor' : 'Reactivate distributor'}
              </Button>
            </Group>
          </Stack>
        )}
      </Panel>
    </li>
  );
}

export function DistributorsPage() {
  const { me } = useSession();
  const canManage = me.permissions.includes('distributors.manage');
  const [list, setList] = useState<Distributor[] | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();

  const load = useCallback(async () => {
    try {
      setList(await api<Distributor[]>('GET', '/distributors'));
    } catch (caught) {
      setError(describeError(caught));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const changed = async (text: string) => {
    setNotice(text);
    await load();
  };
  return (
    <Stack gap="lg" maw={860}>
      <PageHeader
        title="Distributors"
        description="Organisations that sell and service your machines in their area."
      />
      {notice !== undefined && <Notice tone="success">{notice}</Notice>}
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {list === undefined && error === undefined && <BodyText dimmed>Loading…</BodyText>}
      {list?.length === 0 && (
        <Panel>
          <BodyText>No distributors yet.</BodyText>
        </Panel>
      )}
      <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {list?.map((d) => (
          <DistributorRow
            key={`${d.id}:${d.version}`}
            d={d}
            canManage={canManage}
            onChanged={changed}
          />
        ))}
      </Stack>
      {canManage && <AddDistributor onAdded={changed} />}
    </Stack>
  );
}

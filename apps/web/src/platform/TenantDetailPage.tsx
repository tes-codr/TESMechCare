import { Group, SimpleGrid, Stack } from '@mantine/core';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useLocation, useParams } from 'react-router';
import { firstAdminSchema } from '@machinecare/shared';
import { ApiError, api, describeError } from '../access/api';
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
import { check } from '../forms/validate';
import { type ModuleState, type TenantDetail, fieldErrors, when } from './tenants';

// One tenant (TES admin, M1-10): status with a reason (rule 4), modules with their dependency
// rules (rule 5), and the first administrator's invitation (rule 2). Tenant, module and
// file-control fields only, never business data (rule 10).

type Message = { tone: 'success' | 'error' | 'info'; text: string } | undefined;

function StatusPanel({
  tenant,
  onChange,
}: {
  tenant: TenantDetail;
  onChange: () => Promise<void>;
}) {
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState(false);
  const suspend = tenant.status === 'active';

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage(undefined);
    if (reason.trim().length < 3) {
      setReasonError('Give a reason; it is kept in the audit log');
      return;
    }
    setReasonError(undefined);
    setBusy(true);
    try {
      await api('PATCH', `/platform/tenants/${tenant.id}`, {
        status: suspend ? 'suspended' : 'active',
        reason: reason.trim(),
        version: tenant.version,
      });
      setReason('');
      await onChange();
      setMessage({
        tone: 'success',
        text: suspend
          ? 'Tenant suspended. Its people are stopped at their next click.'
          : 'Tenant activated. Its people can sign in again.',
      });
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Status"
      description={
        suspend
          ? 'Suspending stops everyone in this tenant at once. No data is deleted.'
          : 'This tenant is suspended: nobody can sign in to it.'
      }
    >
      {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
      <form onSubmit={(event) => void submit(event)} noValidate aria-label="Change status">
        <Stack gap="md">
          <TextAreaField
            label="Reason"
            name="reason"
            value={reason}
            onChange={setReason}
            required
            {...(reasonError !== undefined && { error: reasonError })}
          />
          <Group justify="flex-end">
            <Button type="submit" variant={suspend ? 'danger' : 'primary'} loading={busy}>
              {suspend ? 'Suspend tenant' : 'Activate tenant'}
            </Button>
          </Group>
        </Stack>
      </form>
    </Panel>
  );
}

function ModulesPanel({
  tenant,
  onChange,
}: {
  tenant: TenantDetail;
  onChange: () => Promise<void>;
}) {
  const [busy, setBusy] = useState<string | undefined>();
  const [message, setMessage] = useState<Message>();

  async function change(module: ModuleState) {
    const state = module.state === 'active' ? 'inactive' : 'active';
    setBusy(module.code);
    setMessage(undefined);
    try {
      await api('PUT', `/platform/tenants/${tenant.id}/modules/${module.code}`, { state });
      await onChange();
      setMessage({
        tone: 'success',
        text: `${module.name} turned ${state === 'active' ? 'on' : 'off'}.`,
      });
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <Panel
      title="Modules"
      description="Turning a module off hides it from the tenant; nothing is deleted, and turning it on again brings everything back."
    >
      {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
      <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {tenant.modules.map((m) => (
          <Group
            key={m.code}
            component="li"
            justify="space-between"
            wrap="wrap"
            gap="xs"
            data-module={m.code}
          >
            <Stack gap={0}>
              <Group gap="xs">
                <BodyText>{m.name}</BodyText>
                <StatusBadge status={m.state} />
              </Group>
              {m.dependsOn.length > 0 && (
                <BodyText dimmed size="sm">
                  {`Needs ${m.dependsOn
                    .map((d) => tenant.modules.find((x) => x.code === d)?.name ?? d)
                    .join(', ')}`}
                </BodyText>
              )}
            </Stack>
            <Button variant="secondary" loading={busy === m.code} onClick={() => void change(m)}>
              {m.state === 'active' ? 'Turn off' : 'Turn on'}
            </Button>
          </Group>
        ))}
      </Stack>
    </Panel>
  );
}

function FirstAdminPanel({
  tenant,
  onChange,
}: {
  tenant: TenantDetail;
  onChange: () => Promise<void>;
}) {
  const [form, setForm] = useState({ name: '', email: '', phone: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  async function submit(event: FormEvent) {
    event.preventDefault();
    const body = {
      name: form.name.trim(),
      email: form.email.trim(),
      ...(form.phone.trim() !== '' && { phone: form.phone.trim() }),
    };
    // The same schema the API uses (@machinecare/shared).
    const checked = check(firstAdminSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    setMessage(undefined);
    if (!checked.ok) return;
    setBusy(true);
    try {
      await api('POST', `/platform/tenants/${tenant.id}/first-admin`, body);
      await onChange();
      setMessage({ tone: 'success', text: `Invitation sent to ${form.email.trim()}.` });
    } catch (caught) {
      setErrors(fieldErrors(caught));
      // Someone accepting at that moment, or an active admin already, is news, not a failure.
      const reason =
        caught instanceof ApiError
          ? (caught.details as { reason?: string } | null)?.reason
          : undefined;
      setMessage({
        tone: reason === 'accepted_meanwhile' || reason === 'active_admin' ? 'info' : 'error',
        text: describeError(caught),
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="First administrator"
      description="Send the invitation again, or correct the name, email or phone of the person who has not accepted yet. The old link stops working."
    >
      <BodyText dimmed size="sm">
        {tenant.firstAdminInvitedAt
          ? `Last invitation sent ${when(tenant.firstAdminInvitedAt)}.`
          : 'No invitation sent yet.'}
      </BodyText>
      {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
      <form
        onSubmit={(event) => void submit(event)}
        noValidate
        aria-label="Invite first administrator"
      >
        <Stack gap="md">
          <TextField
            label="Name"
            name="name"
            value={form.name}
            onChange={set('name')}
            required
            {...(errors['name'] !== undefined && { error: errors['name'] })}
          />
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextField
              label="Email"
              name="email"
              type="email"
              autoComplete="off"
              value={form.email}
              onChange={set('email')}
              required
              {...(errors['email'] !== undefined && { error: errors['email'] })}
            />
            <TextField
              label="Mobile phone"
              name="phone"
              type="tel"
              value={form.phone}
              onChange={set('phone')}
              description="With the country code"
              {...(errors['phone'] !== undefined && { error: errors['phone'] })}
            />
          </SimpleGrid>
          <Group justify="flex-end">
            <Button type="submit" variant="secondary" loading={busy}>
              Send invitation
            </Button>
          </Group>
        </Stack>
      </form>
    </Panel>
  );
}

export function TenantDetailPage() {
  const { id = '' } = useParams();
  const location = useLocation();
  const created = (location.state as { notice?: string } | null)?.notice;
  const [tenant, setTenant] = useState<TenantDetail | undefined>();
  const [error, setError] = useState<string | undefined>();

  const load = useCallback(async () => {
    try {
      setTenant(await api<TenantDetail>('GET', `/platform/tenants/${id}`));
    } catch (caught) {
      setError(describeError(caught));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error !== undefined) return <Notice tone="error">{error}</Notice>;
  if (!tenant) return <BodyText dimmed>Loading…</BodyText>;
  return (
    <Stack gap="lg" maw={860}>
      <PageHeader
        title={tenant.name}
        description={`${tenant.modules.filter((m) => m.state === 'active').length} modules on · created ${when(tenant.createdAt)}`}
        actions={<StatusBadge status={tenant.status} />}
      />
      {created !== undefined && <Notice tone="success">{created}</Notice>}
      <StatusPanel tenant={tenant} onChange={load} />
      <ModulesPanel tenant={tenant} onChange={load} />
      <FirstAdminPanel tenant={tenant} onChange={load} />
      <Panel
        title="Organisation details"
        description="The tenant’s administrator keeps these up to date."
      >
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="xs">
          <BodyText size="sm">{`Legal name: ${tenant.legalName ?? '—'}`}</BodyText>
          <BodyText size="sm">{`Time zone: ${tenant.timezone}`}</BodyText>
          <BodyText size="sm">{`Currency: ${tenant.currency}`}</BodyText>
          <BodyText size="sm">{`Date format: ${tenant.dateFormat}`}</BodyText>
          <BodyText size="sm">{`Service phone: ${tenant.servicePhone ?? '—'}`}</BodyText>
          <BodyText size="sm">
            {`File scanning: ${tenant.fileControls?.scanNewUploads ? 'on' : 'off'}`}
          </BodyText>
        </SimpleGrid>
      </Panel>
    </Stack>
  );
}

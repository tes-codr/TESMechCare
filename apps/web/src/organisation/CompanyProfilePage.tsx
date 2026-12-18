import { profilePatchSchema } from '@machinecare/shared';
import { check } from '../forms/validate';
import { Group, SimpleGrid, Stack } from '@mantine/core';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError, api, describeError } from '../access/api';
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
import { DATE_FORMAT_OPTIONS, fieldErrors } from '../platform/tenants';

// Company profile (tenant admin, M1-10 rule 8, FR-PLT-003): name, address, locale and service
// phone. Status and modules are shown but set only by TES. Saving uses the version read, so
// two people saving at once get a conflict message, never a silent overwrite.

interface Profile {
  id: string;
  name: string;
  legalName: string | null;
  status: string;
  timezone: string;
  currency: string;
  locale: string;
  dateFormat: string;
  address: Record<string, string> | null;
  servicePhone: string | null;
  version: number;
}

const ADDRESS = [
  ['line1', 'Address line 1'],
  ['line2', 'Address line 2'],
  ['city', 'City'],
  ['state', 'State'],
  ['postalCode', 'PIN code'],
  ['country', 'Country'],
] as const;

function toForm(p: Profile): Record<string, string> {
  return {
    name: p.name,
    legalName: p.legalName ?? '',
    timezone: p.timezone,
    currency: p.currency,
    locale: p.locale,
    dateFormat: p.dateFormat,
    servicePhone: p.servicePhone ?? '',
    ...Object.fromEntries(ADDRESS.map(([key]) => [key, p.address?.[key] ?? ''])),
  };
}

export function CompanyProfilePage() {
  const { me, reload } = useSession();
  const canEdit = me.permissions.includes('tenant.profile.edit');
  const [profile, setProfile] = useState<Profile | undefined>();
  const [form, setForm] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | undefined>();
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const p = await api<Profile>('GET', '/tenant');
      setProfile(p);
      setForm(toForm(p));
      setConflict(false);
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const set = (key: string) => (value: string) => setForm((f) => ({ ...f, [key]: value }));
  const text = (key: string) => form[key] ?? '';
  const orNull = (key: string) => (text(key).trim() === '' ? null : text(key).trim());

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!profile) return;
    const address = Object.fromEntries(
      ADDRESS.map(([key]) => [key, text(key).trim()]).filter(([, v]) => v !== ''),
    );
    const body = {
      version: profile.version,
      name: text('name').trim(),
      legalName: orNull('legalName'),
      address: Object.keys(address).length > 0 ? address : null,
      timezone: text('timezone').trim(),
      currency: text('currency').trim().toUpperCase(),
      locale: text('locale').trim(),
      dateFormat: text('dateFormat'),
      servicePhone: orNull('servicePhone'),
    };
    // The same schema the API uses (@machinecare/shared); address fields show under their own names.
    const checked = check(profilePatchSchema, body);
    setErrors(
      checked.ok
        ? {}
        : Object.fromEntries(
            Object.entries(checked.errors).map(([path, t]) => [path.replace(/^address\./, ''), t]),
          ),
    );
    setMessage(undefined);
    if (!checked.ok) return;
    setBusy(true);
    try {
      const saved = await api<Profile>('PATCH', '/tenant', body);
      setProfile(saved);
      setForm(toForm(saved));
      setMessage({ tone: 'success', text: 'Company profile saved.' });
      await reload();
    } catch (caught) {
      setConflict(caught instanceof ApiError && caught.code === 'VERSION_CONFLICT');
      setErrors(
        Object.fromEntries(
          Object.entries(fieldErrors(caught)).map(([path, t]) => [
            path.replace(/^address\./, ''),
            t,
          ]),
        ),
      );
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  const field = (
    key: string,
    label: string,
    extra: { description?: string; type?: 'tel' } = {},
  ) => (
    <TextField
      label={label}
      name={key}
      value={text(key)}
      onChange={set(key)}
      disabled={!canEdit}
      {...extra}
      {...(errors[key] !== undefined && { error: errors[key] })}
    />
  );

  return (
    <Stack gap="lg" maw={760}>
      <PageHeader
        title="Company profile"
        description="Your company’s details, used on documents, emails and machine QR pages."
        {...(profile !== undefined && { actions: <StatusBadge status={profile.status} /> })}
      />
      {message !== undefined && (
        <Notice tone={message.tone}>
          <Stack gap="xs">
            <span>{message.text}</span>
            {conflict && (
              <Group>
                <Button variant="secondary" onClick={() => void load()}>
                  Reload profile
                </Button>
              </Group>
            )}
          </Stack>
        </Notice>
      )}
      {!canEdit && <Notice tone="info">Only your administrator can change these details.</Notice>}
      {!profile ? (
        <BodyText dimmed>Loading…</BodyText>
      ) : (
        <form onSubmit={(event) => void submit(event)} noValidate aria-label="Company profile">
          <Stack gap="lg">
            <Panel title="Company">
              {field('name', 'Company name')}
              {field('legalName', 'Legal name', { description: 'As on invoices and certificates' })}
              {field('servicePhone', 'Service phone', {
                type: 'tel',
                description: 'Shown to customers on machine QR pages',
              })}
            </Panel>
            <Panel title="Address">
              <SimpleGrid cols={{ base: 1, sm: 2 }}>
                {ADDRESS.map(([key, label]) => (
                  <div key={key}>{field(key, label)}</div>
                ))}
              </SimpleGrid>
            </Panel>
            <Panel title="Regional settings">
              <SimpleGrid cols={{ base: 1, sm: 2 }}>
                {field('timezone', 'Time zone', { description: 'Such as Asia/Kolkata' })}
                {field('currency', 'Currency', { description: 'Three letters, such as INR' })}
                {field('locale', 'Language and region', { description: 'Such as en-IN' })}
                <SelectField
                  label="Date format"
                  name="dateFormat"
                  value={text('dateFormat')}
                  onChange={set('dateFormat')}
                  options={DATE_FORMAT_OPTIONS}
                  disabled={!canEdit}
                />
              </SimpleGrid>
            </Panel>
            <Panel
              title="Status"
              description="Set by TES. Your modules are listed under Modules; contact TES support to change either."
            >
              <Group gap="xs">
                <BodyText>Status:</BodyText>
                <StatusBadge status={profile.status} />
              </Group>
            </Panel>
            {canEdit && (
              <Group justify="flex-end">
                <Button type="submit" loading={busy}>
                  Save profile
                </Button>
              </Group>
            )}
          </Stack>
        </form>
      )}
    </Stack>
  );
}

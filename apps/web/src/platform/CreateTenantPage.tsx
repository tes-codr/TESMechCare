import { Group, SimpleGrid, Stack } from '@mantine/core';
import { type FormEvent, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, describeError } from '../access/api';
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
import { DATE_FORMAT_OPTIONS, V1_MODULE_OPTIONS, fieldErrors } from './tenants';

// Create tenant (TES admin, M1-10 rule 1): the tenant, its modules and the first administrator,
// saved in one step. The tenant's ID is made when the form opens and sent with it, so a double
// click or a repeated request creates one tenant. Turning a module on also turns on what it
// needs; turning one off also turns off what depends on it.

const nameOf = (code: string) => V1_MODULE_OPTIONS.find((m) => m.code === code)?.name ?? code;

export function CreateTenantPage() {
  const navigate = useNavigate();
  const [id] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({
    name: '',
    legalName: '',
    timezone: 'Asia/Kolkata',
    currency: 'INR',
    dateFormat: 'DD-MM-YYYY',
    servicePhone: '',
    adminName: '',
    adminEmail: '',
    adminPhone: '',
  });
  const [modules, setModules] = useState<Set<string>>(new Set(['REGISTRY', 'CUSTOMER']));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  function toggle(code: string, on: boolean) {
    const next = new Set(modules);
    if (on) {
      next.add(code);
      for (const d of V1_MODULE_OPTIONS.find((m) => m.code === code)?.dependsOn ?? []) next.add(d);
    } else {
      next.delete(code);
      for (const m of V1_MODULE_OPTIONS) if (m.dependsOn.includes(code)) next.delete(m.code);
    }
    setModules(next);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found = {
      ...(form.name.trim().length < 2 && { name: 'Enter the company name' }),
      ...(form.adminName.trim() === '' && { 'firstAdmin.name': 'Enter the person’s name' }),
      ...(!/^\S+@\S+\.\S+$/.test(form.adminEmail.trim()) && {
        'firstAdmin.email': 'Enter an email address, such as name@company.com',
      }),
    };
    setErrors(found);
    setError(undefined);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      const result = await api<{ id: string; created: boolean }>('POST', '/platform/tenants', {
        id,
        name: form.name.trim(),
        ...(form.legalName.trim() !== '' && { legalName: form.legalName.trim() }),
        timezone: form.timezone.trim(),
        currency: form.currency.trim().toUpperCase(),
        dateFormat: form.dateFormat,
        ...(form.servicePhone.trim() !== '' && { servicePhone: form.servicePhone.trim() }),
        modules: [...modules],
        firstAdmin: {
          name: form.adminName.trim(),
          email: form.adminEmail.trim(),
          ...(form.adminPhone.trim() !== '' && { phone: form.adminPhone.trim() }),
        },
      });
      void navigate(`/platform/tenants/${result.id}`, {
        state: {
          notice: `Tenant created. The invitation was sent to ${form.adminEmail.trim()}.`,
        },
      });
    } catch (caught) {
      setErrors(fieldErrors(caught));
      setError(describeError(caught));
      setBusy(false);
    }
  }

  return (
    <Stack gap="lg" maw={760}>
      <PageHeader
        title="Create tenant"
        description="Add a manufacturer, choose its modules and invite its first administrator. Everything is saved together."
      />
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      <form onSubmit={(event) => void submit(event)} noValidate aria-label="Create tenant">
        <Stack gap="lg">
          <Panel title="Company">
            <TextField
              label="Company name"
              name="name"
              value={form.name}
              onChange={set('name')}
              required
              {...(errors['name'] !== undefined && { error: errors['name'] })}
            />
            <TextField
              label="Legal name"
              name="legalName"
              value={form.legalName}
              onChange={set('legalName')}
              description="As on invoices and certificates, if different"
            />
            <SimpleGrid cols={{ base: 1, sm: 3 }}>
              <TextField
                label="Time zone"
                name="timezone"
                value={form.timezone}
                onChange={set('timezone')}
                {...(errors['timezone'] !== undefined && { error: errors['timezone'] })}
              />
              <TextField
                label="Currency"
                name="currency"
                value={form.currency}
                onChange={set('currency')}
                {...(errors['currency'] !== undefined && { error: errors['currency'] })}
              />
              <SelectField
                label="Date format"
                name="dateFormat"
                value={form.dateFormat}
                onChange={set('dateFormat')}
                options={DATE_FORMAT_OPTIONS}
              />
            </SimpleGrid>
            <TextField
              label="Service phone"
              name="servicePhone"
              type="tel"
              value={form.servicePhone}
              onChange={set('servicePhone')}
              description="Shown to customers on machine QR pages"
              {...(errors['servicePhone'] !== undefined && { error: errors['servicePhone'] })}
            />
          </Panel>
          <Panel
            title="Modules"
            description="Choose what this tenant has paid for. A module that needs another turns it on too."
          >
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              {V1_MODULE_OPTIONS.map((m) => (
                <CheckboxField
                  key={m.code}
                  name={`module-${m.code}`}
                  label={m.name}
                  checked={modules.has(m.code)}
                  onChange={(on) => toggle(m.code, on)}
                  {...(m.dependsOn.length > 0 && {
                    description: `Needs ${m.dependsOn.map(nameOf).join(', ')}`,
                  })}
                />
              ))}
            </SimpleGrid>
          </Panel>
          <Panel
            title="First administrator"
            description="This person gets an email invitation and then invites everyone else."
          >
            <TextField
              label="Name"
              name="adminName"
              value={form.adminName}
              onChange={set('adminName')}
              required
              {...(errors['firstAdmin.name'] !== undefined && { error: errors['firstAdmin.name'] })}
            />
            <TextField
              label="Email"
              name="adminEmail"
              type="email"
              autoComplete="off"
              value={form.adminEmail}
              onChange={set('adminEmail')}
              required
              {...(errors['firstAdmin.email'] !== undefined && {
                error: errors['firstAdmin.email'],
              })}
            />
            <TextField
              label="Mobile phone"
              name="adminPhone"
              type="tel"
              value={form.adminPhone}
              onChange={set('adminPhone')}
              description="With the country code, such as +91 98765 43210"
              {...(errors['firstAdmin.phone'] !== undefined && {
                error: errors['firstAdmin.phone'],
              })}
            />
          </Panel>
          <Group justify="flex-end">
            <BodyText dimmed size="sm">
              The tenant starts as Active.
            </BodyText>
            <Button type="submit" loading={busy}>
              Create tenant and send invitation
            </Button>
          </Group>
        </Stack>
      </form>
    </Stack>
  );
}

import { Group, Stack } from '@mantine/core';
import { type FormEvent, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { newPersonSchema } from '@machinecare/shared';
import { api, describeError } from '../access/api';
import { ENGINEER_ROLES, ROLE_LABEL, assignableRoles, isDistributorRole } from '../access/roles';
import { useSession } from '../access/session';
import { Button, Notice, PageHeader, Panel, SelectField, TextField } from '../components';
import { check } from '../forms/validate';
import { fieldErrors } from '../platform/tenants';
import { DEFAULT_PHONE, type Distributor, myKind } from './people';

// Add person (M1-11 rule 1): name, email, phone, role and, for distributor users, the
// distributor. Saving adds the person and sends the invitation together. The new person's ID
// is made when the form opens, so a double click adds one person. A distributor admin adds
// people to their own distributor only; the API takes it from their session.

export function AddPersonPage() {
  const { me } = useSession();
  const navigate = useNavigate();
  const [id] = useState(() => crypto.randomUUID());
  const roles = assignableRoles(me.permissions);
  const isStaff = myKind(me) === 'staff';
  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: DEFAULT_PHONE,
    role: roles.includes('engineer') ? 'engineer' : (roles[0] ?? ''),
    distributorId: '',
  });
  const [distributors, setDistributors] = useState<Distributor[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));
  const needsDistributor = isStaff && isDistributorRole(form.role);
  const phoneRequired = ENGINEER_ROLES.includes(form.role);

  useEffect(() => {
    if (!isStaff) return;
    api<Distributor[]>('GET', '/distributors')
      .then((list) => setDistributors(list.filter((d) => d.status === 'active')))
      .catch(() => undefined);
  }, [isStaff]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const phone = form.phone.trim() === '+91' || form.phone.trim() === '' ? '' : form.phone.trim();
    const body = {
      id,
      name: form.name.trim(),
      email: form.email.trim(),
      ...(phone !== '' && { phone }),
      roles: [form.role],
      ...(needsDistributor && form.distributorId !== '' && { distributorId: form.distributorId }),
    };
    // The same schema the API uses, plus the two rules the API checks with the session.
    const checked = check(newPersonSchema, body);
    const found = {
      ...(checked.ok ? {} : checked.errors),
      ...(phoneRequired && phone === '' && { phone: 'Engineers need a mobile phone number' }),
      ...(needsDistributor &&
        form.distributorId === '' && { distributorId: 'Choose the distributor' }),
    };
    setErrors(found);
    setError(undefined);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await api('POST', '/memberships', body);
      void navigate(`/people/${id}`, {
        state: {
          notice: `${form.name.trim()} was added and the invitation was sent to ${form.email.trim()}.`,
        },
      });
    } catch (caught) {
      setErrors(fieldErrors(caught));
      setError(describeError(caught));
      setBusy(false);
    }
  }

  const err = (key: string) => (errors[key] !== undefined ? { error: errors[key] } : {});
  return (
    <Stack gap="lg" maw={640}>
      <PageHeader
        title="Add person"
        description="They get an email invitation to join. Their phone is for contact only, never for signing in."
      />
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      <form onSubmit={(event) => void submit(event)} noValidate aria-label="Add person">
        <Panel>
          <TextField
            label="Name"
            name="name"
            value={form.name}
            onChange={set('name')}
            required
            {...err('name')}
          />
          <TextField
            label="Email"
            name="email"
            type="email"
            autoComplete="off"
            value={form.email}
            onChange={set('email')}
            required
            description="The invitation is sent here, and they sign in with it"
            {...err('email')}
          />
          <TextField
            label="Mobile phone"
            name="phone"
            type="tel"
            value={form.phone}
            onChange={set('phone')}
            required={phoneRequired}
            description={phoneRequired ? 'Required for engineers' : 'Optional'}
            {...err('phone')}
          />
          <SelectField
            label="Role"
            name="role"
            value={form.role}
            onChange={set('role')}
            options={roles.map((r) => ({ value: r, label: ROLE_LABEL[r] ?? r }))}
            {...err('roles')}
          />
          {needsDistributor && (
            <SelectField
              label="Distributor"
              name="distributorId"
              value={form.distributorId}
              onChange={set('distributorId')}
              required
              options={[
                { value: '', label: 'Choose…' },
                ...distributors.map((d) => ({ value: d.id, label: d.name })),
              ]}
              {...err('distributorId')}
            />
          )}
          <Group justify="flex-end">
            <Button variant="secondary" onClick={() => void navigate('/people')}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Add and send invitation
            </Button>
          </Group>
        </Panel>
      </form>
    </Stack>
  );
}

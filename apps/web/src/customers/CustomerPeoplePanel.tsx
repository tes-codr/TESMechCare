import { Group, SimpleGrid, Stack } from '@mantine/core';
import { CUSTOMER_ROLES, customerPersonSchema } from '@machinecare/shared';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../access/api';
import { useSession } from '../access/session';
import {
  BodyText,
  Button,
  CheckboxField,
  Notice,
  Panel,
  SelectField,
  StatusBadge,
  TextField,
} from '../components';
import { check } from '../forms/validate';
import { DEFAULT_PHONE } from '../people/people';
import type { CustomerDetail } from './customers';

// A customer's people (M2-11): registered now with a role, site limits and whether they may
// approve estimates; they sign in with the customer portal (M5). Only the tenant admin gives
// customer roles. Site limits narrow what the person will see: only machines the customer owns
// at those sites, never machines it operates for someone else.

interface CustomerPerson {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  status: string;
  roles: string[];
  siteIds: string[];
  canApproveEstimates: boolean;
  signIn: string;
  warning?: string;
  version: number;
}

const ROLE_LABEL: Record<(typeof CUSTOMER_ROLES)[number], string> = {
  customer_admin: 'Customer administrator',
  customer_user: 'Customer user',
};

const SITE_WARNING =
  'With site limits, this person will see only the machines the customer owns at these sites, not the machines it operates for someone else.';

export function CustomerPeoplePanel({ c }: { c: CustomerDetail }) {
  const { me } = useSession();
  const canGive = me.permissions.includes('roles.assign_customer');
  const [people, setPeople] = useState<CustomerPerson[] | undefined>();
  const [form, setForm] = useState({
    id: crypto.randomUUID(),
    name: '',
    email: '',
    phone: DEFAULT_PHONE,
    role: 'customer_admin',
    canApprove: true,
  });
  const [sites, setSites] = useState<Set<string>>(new Set());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'info'; text: string }>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setPeople(await api<CustomerPerson[]>('GET', `/customers/${c.id}/people`).catch(() => []));
  }, [c.id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function register(event: FormEvent) {
    event.preventDefault();
    const phone =
      form.phone.trim() === '' || form.phone.trim() === '+91' ? null : form.phone.trim();
    const body = {
      id: form.id,
      name: form.name.trim(),
      email: form.email.trim(),
      phone,
      roles: [form.role],
      siteIds: [...sites],
      canApproveEstimates: form.canApprove,
    };
    const checked = check(customerPersonSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    setMessage(undefined);
    if (!checked.ok) return;
    setBusy(true);
    try {
      await api('POST', `/customers/${c.id}/people`, body);
      setMessage({
        tone: 'success',
        text: `${body.name} registered. They can sign in when the customer portal arrives.`,
      });
      setForm({
        id: crypto.randomUUID(),
        name: '',
        email: '',
        phone: DEFAULT_PHONE,
        role: 'customer_admin',
        canApprove: true,
      });
      setSites(new Set());
      await load();
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  async function invite(p: CustomerPerson) {
    try {
      await api('POST', `/customer-people/${p.id}/invite`);
    } catch (caught) {
      setMessage({ tone: 'info', text: describeError(caught) });
    }
  }

  const siteName = (id: string) => c.sites.find((s) => s.id === id)?.name ?? '';
  const err = (key: string) => (errors[key] !== undefined ? { error: errors[key] } : {});
  return (
    <Panel
      title="People"
      description="The customer's own people. Registered now; they sign in with the customer portal, which arrives in a later release."
    >
      <Stack gap="sm">
        {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
        {people?.length === 0 && <BodyText dimmed>No people registered yet.</BodyText>}
        <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {people?.map((p) => (
            <Group
              key={p.id}
              component="li"
              justify="space-between"
              wrap="wrap"
              gap="xs"
              data-customer-person={p.name}
            >
              <Stack gap={0}>
                <Group gap="xs">
                  <BodyText>{p.name}</BodyText>
                  <StatusBadge status="not_invited" />
                </Group>
                <BodyText dimmed size="sm">
                  {[
                    p.roles.map((r) => ROLE_LABEL[r as keyof typeof ROLE_LABEL] ?? r).join(', '),
                    p.email,
                    p.siteIds.length === 0
                      ? 'Every site'
                      : `Sites: ${p.siteIds.map(siteName).join(', ')}`,
                    p.canApproveEstimates ? 'Approves estimates' : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </BodyText>
                {p.warning && (
                  <BodyText dimmed size="sm">
                    {p.warning}
                  </BodyText>
                )}
              </Stack>
              {canGive && (
                <Button variant="secondary" onClick={() => void invite(p)}>
                  Invite
                </Button>
              )}
            </Group>
          ))}
        </Stack>
        {canGive && (
          <form
            onSubmit={(event) => void register(event)}
            noValidate
            aria-label="Register a person"
          >
            <Stack gap="xs">
              <SimpleGrid cols={{ base: 1, sm: 2 }}>
                <TextField
                  label="Name"
                  name="personName"
                  value={form.name}
                  onChange={(name) => setForm((f) => ({ ...f, name }))}
                  {...err('name')}
                />
                <TextField
                  label="Email address"
                  name="personEmail"
                  type="email"
                  value={form.email}
                  onChange={(email) => setForm((f) => ({ ...f, email }))}
                  {...err('email')}
                />
                <TextField
                  label="Mobile phone"
                  name="personPhone"
                  type="tel"
                  value={form.phone}
                  onChange={(phone) => setForm((f) => ({ ...f, phone }))}
                  {...err('phone')}
                />
                <SelectField
                  label="Role"
                  name="personRole"
                  value={form.role}
                  onChange={(role) =>
                    setForm((f) => ({ ...f, role, canApprove: role === 'customer_admin' }))
                  }
                  options={CUSTOMER_ROLES.map((r) => ({ value: r, label: ROLE_LABEL[r] }))}
                />
              </SimpleGrid>
              <CheckboxField
                label="May approve estimates"
                name="canApprove"
                checked={form.canApprove}
                onChange={(canApprove) => setForm((f) => ({ ...f, canApprove }))}
              />
              <BodyText size="sm">Sites (none ticked means every site)</BodyText>
              <SimpleGrid cols={{ base: 1, sm: 3 }}>
                {c.sites
                  .filter((s) => s.status === 'active')
                  .map((s) => (
                    <CheckboxField
                      key={s.id}
                      label={s.name}
                      name={`site-${s.id}`}
                      checked={sites.has(s.id)}
                      onChange={(on) =>
                        setSites((all) => {
                          const next = new Set(all);
                          if (on) next.add(s.id);
                          else next.delete(s.id);
                          return next;
                        })
                      }
                    />
                  ))}
              </SimpleGrid>
              {sites.size > 0 && <Notice tone="warning">{SITE_WARNING}</Notice>}
              <Group justify="flex-end">
                <Button type="submit" loading={busy}>
                  Register person
                </Button>
              </Group>
            </Stack>
          </form>
        )}
      </Stack>
    </Panel>
  );
}

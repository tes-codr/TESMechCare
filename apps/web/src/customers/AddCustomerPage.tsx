import { Group, SimpleGrid, Stack } from '@mantine/core';
import { newCustomerSchema } from '@machinecare/shared';
import { type FormEvent, useEffect, useState } from 'react';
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
import { check } from '../forms/validate';
import { DEFAULT_PHONE } from '../people/people';
import { addressOf, gstinUsers } from './customers';

// Add customer (M2-4): the company, at least one site and any contacts, saved together. IDs are
// made when the form opens, so a double click adds one customer. GSTIN is not unique (D-077): the
// form warns when another customer already uses it, and still saves.

interface SiteForm {
  id: string;
  name: string;
  line1: string;
  city: string;
  postalCode: string;
  accessInstructions: string;
}
interface ContactForm {
  id: string;
  site: string;
  name: string;
  email: string;
  phone: string;
  role: string;
  consent: boolean;
}

const newSite = (): SiteForm => ({
  id: crypto.randomUUID(),
  name: '',
  line1: '',
  city: '',
  postalCode: '',
  accessInstructions: '',
});
const newContact = (): ContactForm => ({
  id: crypto.randomUUID(),
  site: '',
  name: '',
  email: '',
  phone: DEFAULT_PHONE,
  role: '',
  consent: false,
});

export function AddCustomerPage() {
  const navigate = useNavigate();
  const [id] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({
    legalName: '',
    displayName: '',
    taxId: '',
    line1: '',
    city: '',
    postalCode: '',
    state: '',
  });
  const [sites, setSites] = useState<SiteForm[]>(() => [newSite()]);
  const [contacts, setContacts] = useState<ContactForm[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | undefined>();
  const [sameGstin, setSameGstin] = useState(0);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => {
    const timer = setTimeout(() => {
      gstinUsers(form.taxId)
        .then(setSameGstin)
        .catch(() => setSameGstin(0));
    }, 400);
    return () => clearTimeout(timer);
  }, [form.taxId]);

  const setSite = (i: number, key: keyof SiteForm, value: string) =>
    setSites((all) => all.map((s, j) => (j === i ? { ...s, [key]: value } : s)));
  const setContact = (i: number, key: keyof ContactForm, value: string | boolean) =>
    setContacts((all) => all.map((c, j) => (j === i ? { ...c, [key]: value } : c)));

  async function submit(event: FormEvent) {
    event.preventDefault();
    const phone = (p: string) => (p.trim() === '' || p.trim() === '+91' ? null : p.trim());
    const body = {
      id,
      legalName: form.legalName.trim(),
      ...(form.displayName.trim() !== '' && { displayName: form.displayName.trim() }),
      taxId: form.taxId.trim() === '' ? null : form.taxId.trim(),
      billingAddress: addressOf({
        line1: form.line1,
        city: form.city,
        postalCode: form.postalCode,
        state: form.state,
      }),
      sites: sites.map((s) => ({
        id: s.id,
        name: s.name.trim(),
        address: addressOf({ line1: s.line1, city: s.city, postalCode: s.postalCode }),
        ...(s.accessInstructions.trim() !== '' && {
          accessInstructions: s.accessInstructions.trim(),
        }),
      })),
      contacts: contacts.map((c) => ({
        id: c.id,
        siteId: c.site === '' ? null : c.site,
        name: c.name.trim(),
        email: c.email.trim() === '' ? null : c.email.trim(),
        phone: phone(c.phone),
        role: c.role.trim() === '' ? null : c.role.trim(),
        consent: c.consent,
      })),
    };
    // The same schema the API uses (@machinecare/shared).
    const checked = check(newCustomerSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    setError(
      checked.ok
        ? undefined
        : 'Some details are missing or not valid. Check the highlighted fields.',
    );
    if (!checked.ok) return;
    setBusy(true);
    try {
      await api('POST', '/customers', body);
      void navigate(`/customers/${id}`, { state: { notice: `${body.legalName} added.` } });
    } catch (caught) {
      setError(describeError(caught));
      setBusy(false);
    }
  }

  const err = (key: string) => (errors[key] !== undefined ? { error: errors[key] } : {});
  return (
    <Stack gap="lg" maw={860}>
      <PageHeader
        title="Add customer"
        description="The company, its sites, and the people to contact. Everything is saved together."
      />
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      <form onSubmit={(event) => void submit(event)} noValidate aria-label="Add customer">
        <Stack gap="lg">
          <Panel title="Company">
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <TextField
                label="Legal name"
                name="legalName"
                value={form.legalName}
                onChange={set('legalName')}
                required
                {...err('legalName')}
              />
              <TextField
                label="Short name"
                name="displayName"
                value={form.displayName}
                onChange={set('displayName')}
                description="Shown in lists; the legal name if empty"
              />
            </SimpleGrid>
            <TextField
              label="GSTIN"
              name="taxId"
              value={form.taxId}
              onChange={set('taxId')}
              description="15 letters and digits, if the customer has one"
              {...err('taxId')}
            />
            {sameGstin > 0 && (
              <Notice tone="warning">
                {`${sameGstin === 1 ? 'Another customer already uses' : `${sameGstin} customers already use`} this GSTIN. Check it is not the same company before adding.`}
              </Notice>
            )}
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <TextField
                label="Billing address"
                name="line1"
                value={form.line1}
                onChange={set('line1')}
              />
              <TextField label="City" name="city" value={form.city} onChange={set('city')} />
              <TextField
                label="PIN code"
                name="postalCode"
                value={form.postalCode}
                onChange={set('postalCode')}
              />
              <TextField label="State" name="state" value={form.state} onChange={set('state')} />
            </SimpleGrid>
          </Panel>
          <Panel title="Sites" description="Where the machines are. At least one.">
            {errors['sites'] !== undefined && <Notice tone="error">{errors['sites']}</Notice>}
            {sites.map((s, i) => (
              <Stack key={s.id} gap="xs" data-site-form={i}>
                <SimpleGrid cols={{ base: 1, sm: 2 }}>
                  <TextField
                    label={`Site ${i + 1} name`}
                    name={`site-${i}-name`}
                    value={s.name}
                    onChange={(v) => setSite(i, 'name', v)}
                    required
                    {...err(`sites.${i}.name`)}
                  />
                  <TextField
                    label="Address"
                    name={`site-${i}-line1`}
                    value={s.line1}
                    onChange={(v) => setSite(i, 'line1', v)}
                  />
                  <TextField
                    label="City"
                    name={`site-${i}-city`}
                    value={s.city}
                    onChange={(v) => setSite(i, 'city', v)}
                  />
                  <TextField
                    label="PIN code"
                    name={`site-${i}-postalCode`}
                    value={s.postalCode}
                    onChange={(v) => setSite(i, 'postalCode', v)}
                  />
                </SimpleGrid>
                <TextField
                  label="Access instructions"
                  name={`site-${i}-access`}
                  value={s.accessInstructions}
                  onChange={(v) => setSite(i, 'accessInstructions', v)}
                  description="Gate, security, parking, who to ask"
                />
                {sites.length > 1 && (
                  <Group justify="flex-end">
                    <Button
                      variant="secondary"
                      onClick={() => setSites((all) => all.filter((_, j) => j !== i))}
                    >
                      Remove this site
                    </Button>
                  </Group>
                )}
              </Stack>
            ))}
            <Group>
              <Button variant="secondary" onClick={() => setSites((all) => [...all, newSite()])}>
                Add another site
              </Button>
            </Group>
          </Panel>
          <Panel
            title="Contacts"
            description="People to call or email about service. Ask before they get messages from us."
          >
            {contacts.length === 0 && <BodyText dimmed>No contacts yet.</BodyText>}
            {contacts.map((c, i) => (
              <Stack key={c.id} gap="xs" data-contact-form={i}>
                <SimpleGrid cols={{ base: 1, sm: 2 }}>
                  <TextField
                    label="Name"
                    name={`contact-${i}-name`}
                    value={c.name}
                    onChange={(v) => setContact(i, 'name', v)}
                    required
                    {...err(`contacts.${i}.name`)}
                  />
                  <TextField
                    label="Role"
                    name={`contact-${i}-role`}
                    value={c.role}
                    onChange={(v) => setContact(i, 'role', v)}
                    description="Such as maintenance head"
                  />
                  <TextField
                    label="Email"
                    name={`contact-${i}-email`}
                    type="email"
                    value={c.email}
                    onChange={(v) => setContact(i, 'email', v)}
                    {...err(`contacts.${i}.email`)}
                  />
                  <TextField
                    label="Mobile phone"
                    name={`contact-${i}-phone`}
                    type="tel"
                    value={c.phone}
                    onChange={(v) => setContact(i, 'phone', v)}
                    {...err(`contacts.${i}.phone`)}
                  />
                </SimpleGrid>
                <SelectField
                  label="Site"
                  name={`contact-${i}-site`}
                  value={c.site}
                  onChange={(v) => setContact(i, 'site', v)}
                  options={[
                    { value: '', label: 'All sites' },
                    ...sites.map((s, j) => ({
                      value: s.id,
                      label: s.name.trim() || `Site ${j + 1}`,
                    })),
                  ]}
                />
                <CheckboxField
                  name={`contact-${i}-consent`}
                  label="Agreed to receive service messages"
                  description="The date of agreement is recorded"
                  checked={c.consent}
                  onChange={(v) => setContact(i, 'consent', v)}
                />
                <Group justify="flex-end">
                  <Button
                    variant="secondary"
                    onClick={() => setContacts((all) => all.filter((_, j) => j !== i))}
                  >
                    Remove this contact
                  </Button>
                </Group>
              </Stack>
            ))}
            <Group>
              <Button
                variant="secondary"
                onClick={() => setContacts((all) => [...all, newContact()])}
              >
                Add a contact
              </Button>
            </Group>
          </Panel>
          <Group justify="flex-end">
            <Button variant="secondary" onClick={() => void navigate('/customers')}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Add customer
            </Button>
          </Group>
        </Stack>
      </form>
    </Stack>
  );
}

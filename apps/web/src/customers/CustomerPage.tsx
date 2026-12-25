import { Group, SimpleGrid, Stack } from '@mantine/core';
import {
  customerPatchSchema,
  externalIdSchema,
  newContactSchema,
  newSiteSchema,
} from '@machinecare/shared';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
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
import { CustomerPeoplePanel } from './CustomerPeoplePanel';
import { DEFAULT_PHONE } from '../people/people';
import { when } from '../platform/tenants';
import {
  type Contact,
  type CustomerDetail,
  RELATIONSHIP_LABEL,
  type Relationship,
  type Site,
  addressLine,
  addressOf,
  gstinUsers,
} from './customers';

// One customer (M2-4): company details, sites, contacts with consent, relationships and
// external IDs. Nothing is deleted: customers, sites and contacts are made inactive. A
// distributor user changes only the customers their distributor added.

type Message = { tone: 'success' | 'error' | 'warning'; text: string } | undefined;

function DetailsPanel({
  c,
  onSaved,
}: {
  c: CustomerDetail;
  onSaved: (text: string) => Promise<void>;
}) {
  const [form, setForm] = useState({
    legalName: c.legal_name,
    displayName: c.display_name,
    taxId: c.tax_id ?? '',
    line1: c.billing_address?.line1 ?? '',
    city: c.billing_address?.city ?? '',
    postalCode: c.billing_address?.postalCode ?? '',
    state: c.billing_address?.state ?? '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message>();
  const [sameGstin, setSameGstin] = useState(c.sameGstinCount);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  useEffect(() => {
    if (form.taxId.replace(/\s/g, '').toUpperCase() === (c.tax_id ?? '')) {
      setSameGstin(c.sameGstinCount);
      return;
    }
    const timer = setTimeout(() => {
      gstinUsers(form.taxId, c.id)
        .then(setSameGstin)
        .catch(() => setSameGstin(0));
    }, 400);
    return () => clearTimeout(timer);
  }, [form.taxId, c.id, c.tax_id, c.sameGstinCount]);

  async function save(event: FormEvent) {
    event.preventDefault();
    const body = {
      version: c.version,
      legalName: form.legalName.trim(),
      displayName: form.displayName.trim(),
      taxId: form.taxId.trim() === '' ? null : form.taxId.trim(),
      billingAddress: addressOf({
        line1: form.line1,
        city: form.city,
        postalCode: form.postalCode,
        state: form.state,
      }),
    };
    const checked = check(customerPatchSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) return;
    setBusy(true);
    setMessage(undefined);
    try {
      await api('PATCH', `/customers/${c.id}`, body);
      await onSaved('Saved.');
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  const err = (key: string) => (errors[key] !== undefined ? { error: errors[key] } : {});
  return (
    <Panel title="Company">
      {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
      <form onSubmit={(event) => void save(event)} noValidate aria-label="Company">
        <Stack gap="md">
          <SimpleGrid cols={{ base: 1, sm: 2 }}>
            <TextField
              label="Legal name"
              name="legalName"
              value={form.legalName}
              onChange={set('legalName')}
              disabled={!c.canChange}
              {...err('legalName')}
            />
            <TextField
              label="Short name"
              name="displayName"
              value={form.displayName}
              onChange={set('displayName')}
              disabled={!c.canChange}
            />
            <TextField
              label="GSTIN"
              name="taxId"
              value={form.taxId}
              onChange={set('taxId')}
              disabled={!c.canChange}
              {...err('taxId')}
            />
            <TextField
              label="Billing address"
              name="line1"
              value={form.line1}
              onChange={set('line1')}
              disabled={!c.canChange}
            />
            <TextField
              label="City"
              name="city"
              value={form.city}
              onChange={set('city')}
              disabled={!c.canChange}
            />
            <TextField
              label="PIN code"
              name="postalCode"
              value={form.postalCode}
              onChange={set('postalCode')}
              disabled={!c.canChange}
            />
          </SimpleGrid>
          {sameGstin > 0 && (
            <Notice tone="warning">
              {`${sameGstin === 1 ? 'Another customer also uses' : `${sameGstin} other customers also use`} this GSTIN. Check they are not the same company.`}
            </Notice>
          )}
          {c.canChange && (
            <Group justify="flex-end">
              <Button type="submit" variant="secondary" loading={busy}>
                Save company details
              </Button>
            </Group>
          )}
        </Stack>
      </form>
    </Panel>
  );
}

function SitesPanel({
  c,
  onSaved,
}: {
  c: CustomerDetail;
  onSaved: (text: string) => Promise<void>;
}) {
  const [id, setId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({
    name: '',
    line1: '',
    city: '',
    postalCode: '',
    accessInstructions: '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState<string | undefined>();
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));

  async function add(event: FormEvent) {
    event.preventDefault();
    const body = {
      id,
      name: form.name.trim(),
      address: addressOf({ line1: form.line1, city: form.city, postalCode: form.postalCode }),
      ...(form.accessInstructions.trim() !== '' && {
        accessInstructions: form.accessInstructions.trim(),
      }),
    };
    const checked = check(newSiteSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) return;
    setBusy('add');
    setMessage(undefined);
    try {
      await api('POST', `/customers/${c.id}/sites`, body);
      setForm({ name: '', line1: '', city: '', postalCode: '', accessInstructions: '' });
      setId(crypto.randomUUID());
      await onSaved(`${body.name} added.`);
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  async function toggle(s: Site) {
    setBusy(s.id);
    setMessage(undefined);
    try {
      await api('PATCH', `/sites/${s.id}`, {
        version: s.version,
        status: s.status === 'active' ? 'inactive' : 'active',
      });
      await onSaved(`${s.name} is now ${s.status === 'active' ? 'inactive' : 'active'}.`);
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <Panel title="Sites" description="Where the machines are.">
      {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
      <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {c.sites.map((s) => (
          <Group
            key={s.id}
            component="li"
            justify="space-between"
            wrap="wrap"
            gap="xs"
            data-site={s.name}
          >
            <Stack gap={0}>
              <Group gap="xs">
                <BodyText>{s.name}</BodyText>
                {s.status !== 'active' && <StatusBadge status={s.status} />}
              </Group>
              <BodyText dimmed size="sm">
                {[addressLine(s.address), s.access_instructions].filter(Boolean).join(' · ') ||
                  'No address yet'}
              </BodyText>
            </Stack>
            {c.canChange && (
              <Button variant="secondary" loading={busy === s.id} onClick={() => void toggle(s)}>
                {s.status === 'active' ? 'Make inactive' : 'Make active'}
              </Button>
            )}
          </Group>
        ))}
      </Stack>
      {c.canChange && (
        <form onSubmit={(event) => void add(event)} noValidate aria-label="Add site">
          <Stack gap="xs">
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <TextField
                label="New site name"
                name="siteName"
                value={form.name}
                onChange={set('name')}
                {...(errors['name'] !== undefined && { error: errors['name'] })}
              />
              <TextField
                label="Address"
                name="siteLine1"
                value={form.line1}
                onChange={set('line1')}
              />
              <TextField label="City" name="siteCity" value={form.city} onChange={set('city')} />
              <TextField
                label="PIN code"
                name="sitePostalCode"
                value={form.postalCode}
                onChange={set('postalCode')}
              />
            </SimpleGrid>
            <Group justify="flex-end">
              <Button type="submit" variant="secondary" loading={busy === 'add'}>
                Add site
              </Button>
            </Group>
          </Stack>
        </form>
      )}
    </Panel>
  );
}

function ContactsPanel({
  c,
  onSaved,
}: {
  c: CustomerDetail;
  onSaved: (text: string) => Promise<void>;
}) {
  const [id, setId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({
    name: '',
    email: '',
    phone: DEFAULT_PHONE,
    role: '',
    site: '',
    consent: false,
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState<string | undefined>();
  const siteName = (siteId: string | null) => c.sites.find((s) => s.id === siteId)?.name;

  async function add(event: FormEvent) {
    event.preventDefault();
    const phone =
      form.phone.trim() === '' || form.phone.trim() === '+91' ? null : form.phone.trim();
    const body = {
      id,
      siteId: form.site === '' ? null : form.site,
      name: form.name.trim(),
      email: form.email.trim() === '' ? null : form.email.trim(),
      phone,
      role: form.role.trim() === '' ? null : form.role.trim(),
      consent: form.consent,
    };
    const checked = check(newContactSchema, body);
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) return;
    setBusy('add');
    setMessage(undefined);
    try {
      await api('POST', `/customers/${c.id}/contacts`, body);
      setForm({ name: '', email: '', phone: DEFAULT_PHONE, role: '', site: '', consent: false });
      setId(crypto.randomUUID());
      await onSaved(`${body.name} added.`);
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  async function consent(contact: Contact) {
    setBusy(contact.id);
    setMessage(undefined);
    try {
      await api('PATCH', `/contacts/${contact.id}`, {
        version: contact.version,
        consent: contact.consent_at === null,
      });
      await onSaved(
        contact.consent_at === null
          ? `${contact.name}'s agreement recorded.`
          : `${contact.name}'s agreement withdrawn.`,
      );
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  const err = (key: string) => (errors[key] !== undefined ? { error: errors[key] } : {});
  return (
    <Panel title="Contacts" description="People to call or email about service.">
      {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
      {c.contacts.length === 0 && <BodyText dimmed>No contacts yet.</BodyText>}
      <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {c.contacts.map((p) => (
          <Group
            key={p.id}
            component="li"
            justify="space-between"
            wrap="wrap"
            gap="xs"
            data-contact={p.name}
          >
            <Stack gap={0}>
              <BodyText>{[p.name, p.role].filter(Boolean).join(' · ')}</BodyText>
              <BodyText dimmed size="sm">
                {[
                  p.phone,
                  p.email,
                  siteName(p.site_id) ?? 'All sites',
                  p.consent_at
                    ? `Agreed to messages ${when(p.consent_at)}`
                    : 'No agreement to messages',
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </BodyText>
            </Stack>
            {c.canChange && (
              <Button variant="secondary" loading={busy === p.id} onClick={() => void consent(p)}>
                {p.consent_at ? 'Withdraw agreement' : 'Record agreement'}
              </Button>
            )}
          </Group>
        ))}
      </Stack>
      {c.canChange && (
        <form onSubmit={(event) => void add(event)} noValidate aria-label="Add contact">
          <Stack gap="xs">
            <SimpleGrid cols={{ base: 1, sm: 2 }}>
              <TextField
                label="New contact name"
                name="contactName"
                value={form.name}
                onChange={(v) => setForm((f) => ({ ...f, name: v }))}
                {...err('name')}
              />
              <TextField
                label="Role"
                name="contactRole"
                value={form.role}
                onChange={(v) => setForm((f) => ({ ...f, role: v }))}
              />
              <TextField
                label="Email"
                name="contactEmail"
                type="email"
                value={form.email}
                onChange={(v) => setForm((f) => ({ ...f, email: v }))}
                {...err('email')}
              />
              <TextField
                label="Mobile phone"
                name="contactPhone"
                type="tel"
                value={form.phone}
                onChange={(v) => setForm((f) => ({ ...f, phone: v }))}
                {...err('phone')}
              />
            </SimpleGrid>
            <SelectField
              label="Site"
              name="contactSite"
              value={form.site}
              onChange={(v) => setForm((f) => ({ ...f, site: v }))}
              options={[
                { value: '', label: 'All sites' },
                ...c.sites
                  .filter((s) => s.status === 'active')
                  .map((s) => ({ value: s.id, label: s.name })),
              ]}
            />
            <CheckboxField
              name="contactConsent"
              label="Agreed to receive service messages"
              checked={form.consent}
              onChange={(v) => setForm((f) => ({ ...f, consent: v }))}
            />
            <Group justify="flex-end">
              <Button type="submit" variant="secondary" loading={busy === 'add'}>
                Add contact
              </Button>
            </Group>
          </Stack>
        </form>
      )}
    </Panel>
  );
}

function OtherPanel({
  c,
  onSaved,
}: {
  c: CustomerDetail;
  onSaved: (text: string) => Promise<void>;
}) {
  const { me } = useSession();
  const [ext, setExt] = useState({ system: '', externalId: '' });
  const [rel, setRel] = useState<{ kind: Relationship['kind']; target: string }>({
    kind: 'operator',
    target: '',
  });
  const [customers, setCustomers] = useState<{ id: string; display_name: string }[]>([]);
  const [distributors, setDistributors] = useState<{ id: string; name: string }[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState<string | undefined>();
  const toCustomer = rel.kind === 'owner' || rel.kind === 'operator';

  useEffect(() => {
    if (!c.canChange) return;
    api<{ items: { id: string; display_name: string }[] }>('GET', '/customers?pageSize=100')
      .then((r) => setCustomers(r.items.filter((x) => x.id !== c.id)))
      .catch(() => undefined);
    if (me.permissions.includes('distributors.view')) {
      api<{ id: string; name: string; status: string }[]>('GET', '/distributors')
        .then((r) => setDistributors(r.filter((d) => d.status === 'active')))
        .catch(() => undefined);
    }
  }, [c.canChange, c.id, me.permissions]);

  async function addRelationship(event: FormEvent) {
    event.preventDefault();
    if (rel.target === '') {
      setErrors({ target: toCustomer ? 'Choose the customer' : 'Choose the distributor' });
      return;
    }
    setErrors({});
    setBusy('rel');
    setMessage(undefined);
    try {
      await api('POST', `/customers/${c.id}/relationships`, {
        kind: rel.kind,
        ...(toCustomer ? { relatedCustomerId: rel.target } : { distributorId: rel.target }),
      });
      setRel({ kind: rel.kind, target: '' });
      await onSaved('Relationship recorded.');
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  async function saveExternal(event: FormEvent) {
    event.preventDefault();
    const checked = check(externalIdSchema, ext);
    setErrors(checked.ok ? {} : checked.errors);
    if (!checked.ok) return;
    setBusy('ext');
    setMessage(undefined);
    try {
      await api('PUT', `/customers/${c.id}/external-ids`, checked.data);
      setExt({ system: '', externalId: '' });
      await onSaved('External ID saved.');
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  async function remove(id: string) {
    setBusy(id);
    setMessage(undefined);
    try {
      await api('DELETE', `/relationships/${id}`);
      await onSaved('Relationship removed.');
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <Panel title="Relationships and external IDs">
      {message !== undefined && <Notice tone={message.tone}>{message.text}</Notice>}
      {c.relationships.length === 0 && <BodyText dimmed>No relationships recorded.</BodyText>}
      {c.relationships.map((r) => (
        <Group key={r.id} justify="space-between" wrap="wrap" gap="xs">
          <BodyText>{`${RELATIONSHIP_LABEL[r.kind]}: ${r.related_customer_name ?? r.distributor_name ?? '—'}`}</BodyText>
          {c.canChange && (
            <Button variant="secondary" loading={busy === r.id} onClick={() => void remove(r.id)}>
              Remove
            </Button>
          )}
        </Group>
      ))}
      {c.canChange && (
        <form
          onSubmit={(event) => void addRelationship(event)}
          noValidate
          aria-label="Add relationship"
        >
          <Group align="flex-end" wrap="wrap">
            <SelectField
              label="Relationship"
              name="relKind"
              value={rel.kind}
              onChange={(v) => setRel({ kind: v as Relationship['kind'], target: '' })}
              options={Object.entries(RELATIONSHIP_LABEL).map(([value, label]) => ({
                value,
                label,
              }))}
            />
            <SelectField
              label={toCustomer ? 'Customer' : 'Distributor'}
              name="relTarget"
              value={rel.target}
              onChange={(v) => setRel((r) => ({ ...r, target: v }))}
              options={[
                { value: '', label: 'Choose…' },
                ...(toCustomer
                  ? customers.map((x) => ({ value: x.id, label: x.display_name }))
                  : distributors.map((d) => ({ value: d.id, label: d.name }))),
              ]}
              {...(errors['target'] !== undefined && { error: errors['target'] })}
            />
            <Button type="submit" variant="secondary" loading={busy === 'rel'}>
              Add relationship
            </Button>
          </Group>
        </form>
      )}
      {c.externalIds.map((e) => (
        <BodyText key={e.system} size="sm">{`ID in ${e.system}: ${e.external_id}`}</BodyText>
      ))}
      {c.canChange && me.permissions.includes('customers.manage') && (
        <form onSubmit={(event) => void saveExternal(event)} noValidate aria-label="External ID">
          <Group align="flex-end" wrap="wrap">
            <TextField
              label="System"
              name="system"
              value={ext.system}
              onChange={(v) => setExt((x) => ({ ...x, system: v }))}
              description="Such as tally or sap"
              {...(errors['system'] !== undefined && { error: errors['system'] })}
            />
            <TextField
              label="ID in that system"
              name="externalId"
              value={ext.externalId}
              onChange={(v) => setExt((x) => ({ ...x, externalId: v }))}
              {...(errors['externalId'] !== undefined && { error: errors['externalId'] })}
            />
            <Button type="submit" variant="secondary" loading={busy === 'ext'}>
              Save external ID
            </Button>
          </Group>
        </form>
      )}
    </Panel>
  );
}

export function CustomerPage() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [customer, setCustomer] = useState<CustomerDetail | undefined>();
  const [notice, setNotice] = useState<string | undefined>(
    (location.state as { notice?: string } | null)?.notice,
  );
  const [error, setError] = useState<string | undefined>();

  const load = useCallback(async () => {
    try {
      setCustomer(await api<CustomerDetail>('GET', `/customers/${id}`));
    } catch (caught) {
      setError(describeError(caught));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error !== undefined) return <Notice tone="error">{error}</Notice>;
  if (!customer) return <BodyText dimmed>Loading…</BodyText>;
  const saved = async (text: string) => {
    await load();
    setNotice(text);
  };
  return (
    <Stack gap="lg" maw={900} key={`${customer.id}:${customer.version}`}>
      <PageHeader
        title={customer.display_name}
        description={[
          customer.legal_name !== customer.display_name ? customer.legal_name : null,
          customer.created_by_distributor ? `Added by ${customer.created_by_distributor}` : null,
        ]
          .filter(Boolean)
          .join(' · ')}
        actions={
          <Group gap="xs">
            {customer.status !== 'active' && <StatusBadge status={customer.status} />}
            <Button variant="secondary" onClick={() => void navigate('/customers')}>
              All customers
            </Button>
          </Group>
        }
      />
      {notice !== undefined && <Notice tone="success">{notice}</Notice>}
      {!customer.canChange && (
        <Notice tone="info">
          You can see this customer because of a machine linked to you. Only the manufacturer
          changes its details.
        </Notice>
      )}
      <DetailsPanel c={customer} onSaved={saved} />
      <SitesPanel c={customer} onSaved={saved} />
      <ContactsPanel c={customer} onSaved={saved} />
      <OtherPanel c={customer} onSaved={saved} />
      <CustomerPeoplePanel c={customer} />
    </Stack>
  );
}

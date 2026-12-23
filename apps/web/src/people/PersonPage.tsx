import { personPatchSchema } from '@machinecare/shared';
import { check } from '../forms/validate';
import { Group, SimpleGrid, Stack } from '@mantine/core';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { ApiError, api, describeError } from '../access/api';
import { DISTRIBUTOR_ROLES, ROLE_LABEL, STAFF_ROLES, assignableRoles } from '../access/roles';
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
  TextAreaField,
  TextField,
} from '../components';
import { fieldErrors, when } from '../platform/tenants';
import { type Distributor, type Person, isInvited } from './people';

// One person (M1-11): details, roles, invitation and access. An invited person can be
// corrected, sent the invitation again or have it cancelled, never suspended (rule 3). For an
// active person the email is their contact email only (rule 11). Nobody changes their own
// roles or access (rule 5); "remove" is suspend, with a reason (rule 10).

type Message = { tone: 'success' | 'error' | 'info'; text: string } | undefined;

function Feedback({ message }: { message: Message }) {
  return message === undefined ? null : <Notice tone={message.tone}>{message.text}</Notice>;
}

function DetailsPanel({
  person,
  onSaved,
}: {
  person: Person;
  onSaved: (p: Person, text: string) => void;
}) {
  const { me } = useSession();
  const canEdit = me.permissions.includes('memberships.edit');
  const [form, setForm] = useState({
    name: person.displayName,
    email: person.contactEmail,
    phone: person.contactPhone ?? '',
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (value: string) =>
    setForm((f) => ({ ...f, [key]: value }));
  const joined = !isInvited(person);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setMessage(undefined);
    const body = {
      version: person.version,
      displayName: form.name.trim(),
      contactEmail: form.email.trim(),
      contactPhone: form.phone.trim() === '' ? null : form.phone.trim(),
    };
    // The same schema the API uses (@machinecare/shared).
    const checked = check(personPatchSchema, body);
    if (!checked.ok) {
      setErrors(checked.errors);
      return;
    }
    setBusy(true);
    try {
      const saved = await api<Person>('PATCH', `/memberships/${person.id}`, body);
      setErrors({});
      onSaved(
        saved,
        !joined && form.email.trim().toLowerCase() !== person.contactEmail
          ? 'Saved. The old invitation link no longer works; send the invitation again.'
          : 'Saved.',
      );
    } catch (caught) {
      setErrors(fieldErrors(caught));
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  const err = (key: string) => (errors[key] !== undefined ? { error: errors[key] } : {});
  return (
    <Panel title="Details">
      <Feedback message={message} />
      <form onSubmit={(event) => void submit(event)} noValidate aria-label="Person details">
        <Stack gap="md">
          <TextField
            label="Name"
            name="name"
            value={form.name}
            onChange={set('name')}
            disabled={!canEdit}
            {...err('displayName')}
          />
          <TextField
            label={joined ? 'Contact email' : 'Email'}
            name="email"
            type="email"
            value={form.email}
            onChange={set('email')}
            disabled={!canEdit}
            description={
              joined
                ? 'Used to contact this person. It does not change the email they sign in with.'
                : 'The invitation goes here. Changing it cancels the link already sent.'
            }
            {...err('contactEmail')}
          />
          <TextField
            label="Mobile phone"
            name="phone"
            type="tel"
            value={form.phone}
            onChange={set('phone')}
            disabled={!canEdit}
            description="For contact only, never for signing in"
            {...err('contactPhone')}
          />
          {canEdit && (
            <Group justify="flex-end">
              <Button type="submit" variant="secondary" loading={busy}>
                Save details
              </Button>
            </Group>
          )}
        </Stack>
      </form>
    </Panel>
  );
}

function RolesPanel({
  person,
  self,
  onSaved,
}: {
  person: Person;
  self: boolean;
  onSaved: (p: Person, text: string) => void;
}) {
  const { me } = useSession();
  const fitting: readonly string[] = person.kind === 'staff' ? STAFF_ROLES : DISTRIBUTOR_ROLES;
  const mine = assignableRoles(me.permissions).filter((r) => fitting.includes(r));
  const [roles, setRoles] = useState<Set<string>>(new Set(person.roles));
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState(false);
  const canEdit = !self && mine.length > 0 && me.permissions.includes('memberships.edit');

  async function save() {
    setMessage(undefined);
    if (roles.size === 0) {
      setMessage({ tone: 'error', text: 'Choose at least one role.' });
      return;
    }
    setBusy(true);
    try {
      onSaved(
        await api<Person>('PUT', `/memberships/${person.id}/roles`, { roles: [...roles] }),
        'Roles saved.',
      );
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Roles"
      description={self ? 'You cannot change your own roles.' : 'What this person can do.'}
    >
      <Feedback message={message} />
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        {fitting.map((r) => (
          <CheckboxField
            key={r}
            name={`role-${r}`}
            label={ROLE_LABEL[r] ?? r}
            checked={roles.has(r)}
            disabled={!canEdit || !mine.includes(r)}
            onChange={(on) => {
              const next = new Set(roles);
              if (on) next.add(r);
              else next.delete(r);
              setRoles(next);
            }}
          />
        ))}
      </SimpleGrid>
      {canEdit && (
        <Group justify="flex-end">
          <Button variant="secondary" loading={busy} onClick={() => void save()}>
            Save roles
          </Button>
        </Group>
      )}
    </Panel>
  );
}

function InvitationPanel({
  person,
  onSaved,
}: {
  person: Person;
  onSaved: (p: Person, text: string) => void;
}) {
  const { me } = useSession();
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState<string | undefined>();
  if (!me.permissions.includes('memberships.invite')) return null;

  async function act(kind: 'send' | 'cancel') {
    setBusy(kind);
    setMessage(undefined);
    try {
      if (kind === 'send') {
        await api('POST', `/memberships/${person.id}/invite`);
        onSaved(
          await api<Person>('GET', `/memberships/${person.id}`),
          `Invitation sent to ${person.contactEmail}.`,
        );
      } else {
        onSaved(
          await api<Person>('POST', `/memberships/${person.id}/cancel-invitation`),
          'Invitation cancelled. The link no longer works.',
        );
      }
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(undefined);
    }
  }

  const description =
    person.state === 'invitation_sent'
      ? `Sent to ${person.contactEmail}${person.invitationExpiresAt ? `; the link works until ${when(person.invitationExpiresAt)}` : ''}.`
      : person.state === 'not_invited'
        ? 'No invitation has been sent yet. Check the details, then send it.'
        : person.state === 'invitation_expired'
          ? 'The link has expired. Send the invitation again.'
          : 'The invitation was cancelled. Correct the details if needed, then send it again.';
  return (
    <Panel
      title="Invitation"
      description={`${description} This person has not joined yet, so there is no account to suspend.`}
    >
      <Feedback message={message} />
      <Group justify="flex-end">
        {person.state === 'invitation_sent' && (
          <Button
            variant="secondary"
            loading={busy === 'cancel'}
            onClick={() => void act('cancel')}
          >
            Cancel invitation
          </Button>
        )}
        <Button loading={busy === 'send'} onClick={() => void act('send')}>
          {person.state === 'not_invited' ? 'Send invitation' : 'Send invitation again'}
        </Button>
      </Group>
    </Panel>
  );
}

function AccessPanel({
  person,
  self,
  onSaved,
}: {
  person: Person;
  self: boolean;
  onSaved: (p: Person, text: string) => void;
}) {
  const { me } = useSession();
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>();
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState(false);
  const suspend = person.state === 'active';
  const allowed = suspend
    ? me.permissions.includes('memberships.suspend')
    : me.permissions.includes('memberships.reactivate');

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
      const saved = await api<Person>(
        'POST',
        `/memberships/${person.id}/${suspend ? 'suspend' : 'reactivate'}`,
        {
          reason: reason.trim(),
        },
      );
      setReason('');
      onSaved(
        saved,
        suspend
          ? 'Suspended. Their access to this organisation stops at their next click.'
          : 'Reactivated.',
      );
    } catch (caught) {
      const last =
        caught instanceof ApiError &&
        (caught.details as { reason?: string } | null)?.reason === 'last_admin';
      setMessage({ tone: last ? 'info' : 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  const description = self
    ? 'You cannot suspend or reactivate yourself.'
    : suspend
      ? 'Suspending removes this person’s access to your organisation. Nothing is deleted, and they can be reactivated.'
      : allowed
        ? 'This person is suspended. Reactivating gives their access back.'
        : 'This person is suspended. Only your organisation’s administrator can reactivate them.';
  return (
    <Panel title="Access" description={description}>
      <Feedback message={message} />
      {!self && allowed && (
        <form
          onSubmit={(event) => void submit(event)}
          noValidate
          aria-label={suspend ? 'Suspend' : 'Reactivate'}
        >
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
                {suspend ? 'Suspend' : 'Reactivate'}
              </Button>
            </Group>
          </Stack>
        </form>
      )}
    </Panel>
  );
}

function DistributorPanel({
  person,
  onSaved,
}: {
  person: Person;
  onSaved: (p: Person, text: string) => void;
}) {
  const [distributors, setDistributors] = useState<Distributor[]>([]);
  const [target, setTarget] = useState('');
  const [message, setMessage] = useState<Message>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Distributor[]>('GET', '/distributors')
      .then((list) =>
        setDistributors(
          list.filter((d) => d.status === 'active' && d.id !== person.distributor?.id),
        ),
      )
      .catch(() => undefined);
  }, [person.distributor?.id]);

  async function move() {
    if (target === '') return;
    setBusy(true);
    setMessage(undefined);
    try {
      const saved = await api<Person>('PATCH', `/memberships/${person.id}`, {
        version: person.version,
        distributorId: target,
      });
      onSaved(saved, `Moved to ${saved.distributor?.name ?? 'the distributor'}.`);
      setTarget('');
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      title="Distributor"
      description={`Works for ${person.distributor?.name ?? '—'}. Moving them gives the new distributor their access; the old one loses it.`}
    >
      <Feedback message={message} />
      <Group align="flex-end" wrap="wrap">
        <SelectField
          label="Move to"
          name="moveTo"
          value={target}
          onChange={setTarget}
          options={[
            { value: '', label: 'Choose…' },
            ...distributors.map((d) => ({ value: d.id, label: d.name })),
          ]}
        />
        <Button
          variant="secondary"
          loading={busy}
          disabled={target === ''}
          onClick={() => void move()}
        >
          Move
        </Button>
      </Group>
    </Panel>
  );
}

export function PersonPage() {
  const { id = '' } = useParams();
  const { me } = useSession();
  const navigate = useNavigate();
  const location = useLocation();
  const [person, setPerson] = useState<Person | undefined>();
  const [notice, setNotice] = useState<string | undefined>(
    (location.state as { notice?: string } | null)?.notice,
  );
  const [error, setError] = useState<string | undefined>();

  const load = useCallback(async () => {
    try {
      setPerson(await api<Person>('GET', `/memberships/${id}`));
    } catch (caught) {
      setError(describeError(caught));
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  if (error !== undefined) return <Notice tone="error">{error}</Notice>;
  if (!person) return <BodyText dimmed>Loading…</BodyText>;
  const self = person.id === me.session.membershipId;
  const saved = (p: Person, text: string) => {
    setPerson(p);
    setNotice(text);
  };
  return (
    <Stack gap="lg" maw={760} key={`${person.id}:${person.version}`}>
      <PageHeader
        title={person.displayName}
        description={[
          person.roles.map((r) => ROLE_LABEL[r] ?? r).join(', '),
          person.distributor?.name,
        ]
          .filter(Boolean)
          .join(' · ')}
        actions={
          <Group gap="xs">
            <StatusBadge status={person.state} />
            <Button variant="secondary" onClick={() => void navigate('/people')}>
              All people
            </Button>
          </Group>
        }
      />
      {notice !== undefined && <Notice tone="success">{notice}</Notice>}
      {isInvited(person) && <InvitationPanel person={person} onSaved={saved} />}
      <DetailsPanel person={person} onSaved={saved} />
      <RolesPanel person={person} self={self} onSaved={saved} />
      {!isInvited(person) && <AccessPanel person={person} self={self} onSaved={saved} />}
      {person.kind === 'distributor' &&
        me.permissions.includes('memberships.change_distributor') && (
          <DistributorPanel person={person} onSaved={saved} />
        )}
    </Stack>
  );
}

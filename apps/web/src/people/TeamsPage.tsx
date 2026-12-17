import { Group, SimpleGrid, Stack } from '@mantine/core';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../access/api';
import { useSession } from '../access/session';
import {
  BodyText,
  Button,
  CheckboxField,
  Notice,
  PageHeader,
  Panel,
  TextField,
} from '../components';
import type { PeoplePage } from './people';

// Teams (M1-11 rule 7): groups of staff, such as a service team for a territory. Only the
// tenant admin adds teams or changes their members.

interface Team {
  id: string;
  name: string;
  territory: string | null;
  version: number;
  members: { id: string; name: string }[];
}

function MembersEditor({
  team,
  onSaved,
}: {
  team: Team;
  onSaved: (text: string) => Promise<void>;
}) {
  const [people, setPeople] = useState<PeoplePage['items']>([]);
  const [chosen, setChosen] = useState<Set<string>>(new Set(team.members.map((m) => m.id)));
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<PeoplePage>('GET', '/memberships?kind=staff&pageSize=100')
      .then((r) => setPeople(r.items.filter((p) => p.state !== 'suspended')))
      .catch((caught: unknown) => setError(describeError(caught)));
  }, []);

  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      await api('PUT', `/teams/${team.id}/members`, {
        membershipIds: [...chosen],
        version: team.version,
      });
      await onSaved(`${team.name}: members saved.`);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack gap="sm">
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      <SimpleGrid cols={{ base: 1, sm: 2 }}>
        {people.map((p) => (
          <CheckboxField
            key={p.id}
            name={`member-${p.id}`}
            label={p.displayName}
            description={p.contactEmail}
            checked={chosen.has(p.id)}
            onChange={(on) => {
              const next = new Set(chosen);
              if (on) next.add(p.id);
              else next.delete(p.id);
              setChosen(next);
            }}
          />
        ))}
      </SimpleGrid>
      <Group justify="flex-end">
        <Button loading={busy} onClick={() => void save()}>
          Save members
        </Button>
      </Group>
    </Stack>
  );
}

export function TeamsPage() {
  const { me } = useSession();
  const canManage = me.permissions.includes('teams.manage');
  const [teams, setTeams] = useState<Team[] | undefined>();
  const [editing, setEditing] = useState<string | undefined>();
  const [id, setId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({ name: '', territory: '' });
  const [nameError, setNameError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setTeams(await api<Team[]>('GET', '/teams'));
    } catch (caught) {
      setError(describeError(caught));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function add(event: FormEvent) {
    event.preventDefault();
    if (form.name.trim() === '') {
      setNameError('Enter the team’s name');
      return;
    }
    setNameError(undefined);
    setBusy(true);
    setError(undefined);
    try {
      await api('POST', '/teams', {
        id,
        name: form.name.trim(),
        territory: form.territory.trim() || null,
      });
      setNotice(`${form.name.trim()} added.`);
      setForm({ name: '', territory: '' });
      setId(crypto.randomUUID());
      await load();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack gap="lg" maw={860}>
      <PageHeader
        title="Teams"
        description="Groups of your staff, such as a service team for an area."
      />
      {notice !== undefined && <Notice tone="success">{notice}</Notice>}
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {teams === undefined && error === undefined && <BodyText dimmed>Loading…</BodyText>}
      {teams?.length === 0 && (
        <Panel>
          <BodyText>No teams yet.</BodyText>
        </Panel>
      )}
      <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {teams?.map((t) => (
          <li key={`${t.id}:${t.version}`} data-team={t.name}>
            <Panel>
              <Group justify="space-between" wrap="wrap" gap="sm">
                <Stack gap={2}>
                  <BodyText>{t.name}</BodyText>
                  <BodyText dimmed size="sm">
                    {[
                      t.territory,
                      t.members.length === 0
                        ? 'No members'
                        : t.members.map((m) => m.name).join(', '),
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </BodyText>
                </Stack>
                {canManage && (
                  <Button
                    variant="secondary"
                    onClick={() => setEditing(editing === t.id ? undefined : t.id)}
                  >
                    {editing === t.id ? 'Close' : 'Change members'}
                  </Button>
                )}
              </Group>
              {editing === t.id && (
                <MembersEditor
                  team={t}
                  onSaved={async (text) => {
                    setNotice(text);
                    setEditing(undefined);
                    await load();
                  }}
                />
              )}
            </Panel>
          </li>
        ))}
      </Stack>
      {canManage && (
        <Panel title="Add team">
          <form onSubmit={(event) => void add(event)} noValidate aria-label="Add team">
            <Stack gap="md">
              <SimpleGrid cols={{ base: 1, sm: 2 }}>
                <TextField
                  label="Name"
                  name="teamName"
                  value={form.name}
                  onChange={(v) => setForm((f) => ({ ...f, name: v }))}
                  required
                  {...(nameError !== undefined && { error: nameError })}
                />
                <TextField
                  label="Territory"
                  name="territory"
                  value={form.territory}
                  onChange={(v) => setForm((f) => ({ ...f, territory: v }))}
                  description="Optional, such as Pune and Nashik"
                />
              </SimpleGrid>
              <Group justify="flex-end">
                <Button type="submit" loading={busy}>
                  Add team
                </Button>
              </Group>
            </Stack>
          </form>
        </Panel>
      )}
    </Stack>
  );
}

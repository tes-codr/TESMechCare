import { Box, Group, SimpleGrid, Stack } from '@mantine/core';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { api, describeError } from '../access/api';
import { useSession } from '../access/session';
import { BodyText, Button, Notice, PageHeader, Panel, SelectField, TextField } from '../components';

// Org units (M1-11 rules 7 and 9): the company, its branches and departments as a tree. Only
// the tenant admin adds or moves units; a unit cannot go under itself or one of its own units
// (the API refuses it, and the screen does not offer those choices).

interface OrgUnit {
  id: string;
  name: string;
  type: string;
  parent_id: string | null;
  version: number;
}

const TYPES = [
  { value: 'company', label: 'Company' },
  { value: 'branch', label: 'Branch' },
  { value: 'department', label: 'Department' },
];
const typeLabel = (type: string) => TYPES.find((t) => t.value === type)?.label ?? type;

/** Units in tree order, each with its depth. */
function tree(units: OrgUnit[]): { unit: OrgUnit; depth: number }[] {
  const out: { unit: OrgUnit; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const u of units.filter((x) => x.parent_id === parent)) {
      out.push({ unit: u, depth });
      walk(u.id, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

/** The unit and everything under it: never offered as its new parent. */
function underneath(units: OrgUnit[], id: string): Set<string> {
  const found = new Set([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const u of units) {
      if (u.parent_id !== null && found.has(u.parent_id) && !found.has(u.id)) {
        found.add(u.id);
        grew = true;
      }
    }
  }
  return found;
}

export function OrgUnitsPage() {
  const { me } = useSession();
  const canManage = me.permissions.includes('org_units.manage');
  const [units, setUnits] = useState<OrgUnit[] | undefined>();
  const [moving, setMoving] = useState<string | undefined>();
  const [moveTo, setMoveTo] = useState('');
  const [id, setId] = useState(() => crypto.randomUUID());
  const [form, setForm] = useState({ name: '', type: 'branch', parentId: '' });
  const [nameError, setNameError] = useState<string | undefined>();
  const [notice, setNotice] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setUnits(await api<OrgUnit[]>('GET', '/org-units'));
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
      setNameError('Enter the unit’s name');
      return;
    }
    setNameError(undefined);
    setBusy(true);
    setError(undefined);
    try {
      await api('POST', '/org-units', {
        id,
        name: form.name.trim(),
        type: form.type,
        parentId: form.parentId || null,
      });
      setNotice(`${form.name.trim()} added.`);
      setForm({ name: '', type: 'branch', parentId: '' });
      setId(crypto.randomUUID());
      await load();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }

  async function move(unit: OrgUnit) {
    setBusy(true);
    setError(undefined);
    try {
      await api('PATCH', `/org-units/${unit.id}`, {
        version: unit.version,
        parentId: moveTo || null,
      });
      setNotice(`${unit.name} moved.`);
      setMoving(undefined);
      await load();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }

  const all = units ?? [];
  const parentOptions = (exclude: Set<string>) => [
    { value: '', label: 'Top level' },
    ...tree(all)
      .filter(({ unit }) => !exclude.has(unit.id))
      .map(({ unit, depth }) => ({ value: unit.id, label: `${'— '.repeat(depth)}${unit.name}` })),
  ];
  return (
    <Stack gap="lg" maw={860}>
      <PageHeader title="Org units" description="Your company, its branches and departments." />
      {notice !== undefined && <Notice tone="success">{notice}</Notice>}
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {units === undefined && error === undefined && <BodyText dimmed>Loading…</BodyText>}
      {units?.length === 0 && (
        <Panel>
          <BodyText>No org units yet.</BodyText>
        </Panel>
      )}
      {all.length > 0 && (
        <Panel>
          <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
            {tree(all).map(({ unit, depth }) => (
              <li key={unit.id} data-org-unit={unit.name}>
                <Box pl={depth * 20}>
                  <Group justify="space-between" wrap="wrap" gap="xs">
                    <BodyText>{`${unit.name} · ${typeLabel(unit.type)}`}</BodyText>
                    {canManage && (
                      <Button
                        variant="secondary"
                        onClick={() => {
                          setMoving(moving === unit.id ? undefined : unit.id);
                          setMoveTo(unit.parent_id ?? '');
                        }}
                      >
                        {moving === unit.id ? 'Close' : 'Move'}
                      </Button>
                    )}
                  </Group>
                  {moving === unit.id && (
                    <Group align="flex-end" wrap="wrap" mt="xs">
                      <SelectField
                        label="Put under"
                        name={`move-${unit.id}`}
                        value={moveTo}
                        onChange={setMoveTo}
                        options={parentOptions(underneath(all, unit.id))}
                      />
                      <Button loading={busy} onClick={() => void move(unit)}>
                        Move
                      </Button>
                    </Group>
                  )}
                </Box>
              </li>
            ))}
          </Stack>
        </Panel>
      )}
      {canManage && (
        <Panel title="Add org unit">
          <form onSubmit={(event) => void add(event)} noValidate aria-label="Add org unit">
            <Stack gap="md">
              <SimpleGrid cols={{ base: 1, sm: 3 }}>
                <TextField
                  label="Name"
                  name="unitName"
                  value={form.name}
                  onChange={(v) => setForm((f) => ({ ...f, name: v }))}
                  required
                  {...(nameError !== undefined && { error: nameError })}
                />
                <SelectField
                  label="Type"
                  name="type"
                  value={form.type}
                  onChange={(v) => setForm((f) => ({ ...f, type: v }))}
                  options={TYPES}
                />
                <SelectField
                  label="Under"
                  name="parentId"
                  value={form.parentId}
                  onChange={(v) => setForm((f) => ({ ...f, parentId: v }))}
                  options={parentOptions(new Set())}
                />
              </SimpleGrid>
              <Group justify="flex-end">
                <Button type="submit" loading={busy}>
                  Add org unit
                </Button>
              </Group>
            </Stack>
          </form>
        </Panel>
      )}
    </Stack>
  );
}

import { platformSettingsPatchSchema } from '@machinecare/shared';
import { check } from '../forms/validate';
import { Group, SimpleGrid, Stack } from '@mantine/core';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError, api, describeError } from '../access/api';
import { BodyText, Button, Notice, NumberField, PageHeader, Panel, TextField } from '../components';
import { fieldErrors } from './tenants';

// Platform settings (TES admin, M1-10 rule 9, D-072): sign-in, reset and link limits. Only the
// settings someone changed are sent, so the rest keep following their defaults. The API refuses
// values out of range and a save based on an older version (VERSION_CONFLICT).

type Settings = Record<string, unknown>;

interface Field {
  /** Path in the settings, such as resetRequestLimits.perAccountPerHour. */
  path: string;
  label: string;
  min: number;
  max: number;
  /** The stored number is this many times the shown one (seconds shown in minutes or hours). */
  scale?: number;
  unit?: string;
}

const GROUPS: { title: string; description: string; fields: Field[] }[] = [
  {
    title: 'Password-reset requests',
    description:
      'Requests per hour. Over the account limit nothing is sent; over the address limit the request is refused.',
    fields: [
      { path: 'resetRequestLimits.perAccountPerHour', label: 'Per account', min: 1, max: 10 },
      { path: 'resetRequestLimits.perIpPerHour', label: 'Per network address', min: 10, max: 100 },
    ],
  },
  {
    title: 'Sign-in failures',
    description: 'Wrong passwords allowed within the window before sign-in is paused.',
    fields: [
      { path: 'signInLimits.accountFailures', label: 'Per account', min: 3, max: 20 },
      { path: 'signInLimits.ipFailures', label: 'Per network address', min: 10, max: 1000 },
      { path: 'signInLimits.windowMinutes', label: 'Window', min: 1, max: 60, unit: 'minutes' },
    ],
  },
  {
    title: 'Links',
    description: 'How long emailed links work.',
    fields: [
      {
        path: 'passwordResetLinkMinutes',
        label: 'Password reset',
        min: 5,
        max: 1440,
        unit: 'minutes',
      },
      {
        path: 'adminSetupLinkMinutes',
        label: 'TES admin setup',
        min: 5,
        max: 1440,
        unit: 'minutes',
      },
      { path: 'emailChangeLinkHours', label: 'Email change', min: 1, max: 48, unit: 'hours' },
    ],
  },
  {
    title: 'Sessions',
    description: 'Administrators are TES admins and tenant administrators.',
    fields: [
      {
        path: 'sessionLimits.admin.idleSeconds',
        label: 'Administrators: idle',
        min: 5,
        max: 129600,
        scale: 60,
        unit: 'minutes',
      },
      {
        path: 'sessionLimits.admin.absoluteSeconds',
        label: 'Administrators: longest',
        min: 1,
        max: 8760,
        scale: 3600,
        unit: 'hours',
      },
      {
        path: 'sessionLimits.standard.idleSeconds',
        label: 'Everyone else: idle',
        min: 5,
        max: 129600,
        scale: 60,
        unit: 'minutes',
      },
      {
        path: 'sessionLimits.standard.absoluteSeconds',
        label: 'Everyone else: longest',
        min: 1,
        max: 8760,
        scale: 3600,
        unit: 'hours',
      },
      {
        path: 'reauthenticationMinutes',
        label: 'Confirm password again after',
        min: 1,
        max: 60,
        unit: 'minutes',
      },
      {
        path: 'mfaRepromptDays',
        label: 'Ask for two-step sign-in again after',
        min: 1,
        max: 365,
        unit: 'days',
      },
    ],
  },
];
const FIELDS = GROUPS.flatMap((g) => g.fields);

const read = (settings: Settings, path: string): unknown =>
  path.split('.').reduce<unknown>((v, k) => (v as Settings | undefined)?.[k], settings);

function write(settings: Settings, path: string, value: unknown): Settings {
  const [head = '', ...rest] = path.split('.');
  if (rest.length === 0) return { ...settings, [head]: value };
  return { ...settings, [head]: write((settings[head] as Settings) ?? {}, rest.join('.'), value) };
}

function toForm(settings: Settings): Record<string, string> {
  const form: Record<string, string> = Object.fromEntries(
    FIELDS.map((f) => [f.path, String(Number(read(settings, f.path)) / (f.scale ?? 1))]),
  );
  form['signInLimits.lockMinutes'] = (
    (read(settings, 'signInLimits.lockMinutes') as number[]) ?? []
  ).join(', ');
  return form;
}

export function PlatformSettingsPage() {
  const [loaded, setLoaded] = useState<{ settings: Settings; version: number } | undefined>();
  const [form, setForm] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | undefined>();
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api<{ settings: Settings; version: number }>(
        'GET',
        '/platform/settings',
      );
      setLoaded(result);
      setForm(toForm(result.settings));
      setConflict(false);
    } catch (caught) {
      setMessage({ tone: 'error', text: describeError(caught) });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!loaded) return;
    const found: Record<string, string> = {};
    let next: Settings = loaded.settings;
    for (const f of FIELDS) {
      const shown = Number(form[f.path]);
      if (!Number.isInteger(shown) || shown < f.min || shown > f.max) {
        found[f.path] = `Enter a whole number from ${f.min} to ${f.max}`;
      } else next = write(next, f.path, shown * (f.scale ?? 1));
    }
    const locks = (form['signInLimits.lockMinutes'] ?? '').split(',').map((s) => Number(s.trim()));
    if (
      locks.length < 1 ||
      locks.length > 5 ||
      locks.some((n) => !Number.isInteger(n) || n < 1 || n > 15)
    ) {
      found['signInLimits.lockMinutes'] =
        'One to five whole numbers from 1 to 15, separated by commas';
    } else next = write(next, 'signInLimits.lockMinutes', locks);
    setErrors(found);
    setMessage(undefined);
    if (Object.keys(found).length > 0) return;
    // Only the groups that changed, so the others keep their defaults.
    const patch = Object.fromEntries(
      Object.entries(next).filter(
        ([key, value]) => JSON.stringify(value) !== JSON.stringify(loaded.settings[key]),
      ),
    );
    if (Object.keys(patch).length === 0) {
      setMessage({ tone: 'success', text: 'Nothing changed.' });
      return;
    }
    // Finally the same schema the API uses (@machinecare/shared): for example an idle limit
    // longer than the session itself.
    const checked = check(platformSettingsPatchSchema, patch);
    if (!checked.ok) {
      setErrors(checked.errors);
      setMessage({ tone: 'error', text: Object.values(checked.errors).join(' ') });
      return;
    }
    setBusy(true);
    try {
      const saved = await api<{ settings: Settings; version: number }>(
        'PATCH',
        '/platform/settings',
        {
          settings: patch,
          version: loaded.version,
        },
      );
      setLoaded(saved);
      setForm(toForm(saved.settings));
      setMessage({ tone: 'success', text: 'Settings saved. They apply from the next request.' });
    } catch (caught) {
      setConflict(caught instanceof ApiError && caught.code === 'VERSION_CONFLICT');
      const byPath = fieldErrors(caught);
      setErrors(
        Object.fromEntries(
          Object.entries(byPath).map(([path, text]) => [path.replace(/^settings\./, ''), text]),
        ),
      );
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  const error = (path: string) => (errors[path] !== undefined ? { error: errors[path] } : {});

  return (
    <Stack gap="lg" maw={860}>
      <PageHeader
        title="Platform settings"
        description="Limits that apply to every tenant. Changes are kept in the audit log."
      />
      {message !== undefined && (
        <Notice tone={message.tone}>
          <Stack gap="xs">
            <span>{message.text}</span>
            {conflict && (
              <Group>
                <Button variant="secondary" onClick={() => void load()}>
                  Reload settings
                </Button>
              </Group>
            )}
          </Stack>
        </Notice>
      )}
      {!loaded ? (
        <BodyText dimmed>Loading…</BodyText>
      ) : (
        <form onSubmit={(event) => void submit(event)} noValidate aria-label="Platform settings">
          <Stack gap="lg">
            {GROUPS.map((group) => (
              <Panel key={group.title} title={group.title} description={group.description}>
                <SimpleGrid cols={{ base: 1, sm: 2 }}>
                  {group.fields.map((f) => (
                    <NumberField
                      key={f.path}
                      label={f.unit ? `${f.label} (${f.unit})` : f.label}
                      name={f.path}
                      value={form[f.path] ?? ''}
                      min={f.min}
                      max={f.max}
                      description={`${f.min} to ${f.max}`}
                      onChange={(value) => setForm((v) => ({ ...v, [f.path]: value }))}
                      {...error(f.path)}
                    />
                  ))}
                  {group.title === 'Sign-in failures' && (
                    <TextField
                      label="Pause lengths (minutes)"
                      name="signInLimits.lockMinutes"
                      description="Each further pause in a day, such as 5, 10, 15"
                      value={form['signInLimits.lockMinutes'] ?? ''}
                      onChange={(value) =>
                        setForm((v) => ({ ...v, 'signInLimits.lockMinutes': value }))
                      }
                      {...error('signInLimits.lockMinutes')}
                    />
                  )}
                </SimpleGrid>
              </Panel>
            ))}
            <Group justify="flex-end">
              <Button type="submit" loading={busy}>
                Save settings
              </Button>
            </Group>
          </Stack>
        </form>
      )}
    </Stack>
  );
}

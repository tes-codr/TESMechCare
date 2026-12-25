import { tenantSettingsPatchSchema } from '@machinecare/shared';
import { check } from '../forms/validate';
import { Group, Stack } from '@mantine/core';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { ApiError, api, describeError } from '../access/api';
import { useSession } from '../access/session';
import { BodyText, Button, Notice, NumberField, PageHeader, Panel } from '../components';

// Organisation settings (tenant admin, M1-10 rule 9, D-072): how long invitation links work,
// 1 to 14 days. The API refuses other values and an outdated save (VERSION_CONFLICT).

interface Settings {
  settings: { invitationLinkDays: number };
  version: number;
}

export function OrganisationSettingsPage() {
  const { me } = useSession();
  const canEdit = me.permissions.includes('tenant.settings.edit');
  const [loaded, setLoaded] = useState<Settings | undefined>();
  const [days, setDays] = useState('');
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [message, setMessage] = useState<{ tone: 'success' | 'error'; text: string } | undefined>();
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const result = await api<Settings>('GET', '/tenant/settings');
      setLoaded(result);
      setDays(String(result.settings.invitationLinkDays));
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
    const value = Number(days);
    setMessage(undefined);
    // The same schema the API uses (@machinecare/shared), with a plain message.
    if (!check(tenantSettingsPatchSchema, { invitationLinkDays: value }).ok) {
      setFieldError('Enter a whole number of days from 1 to 14');
      return;
    }
    setFieldError(undefined);
    setBusy(true);
    try {
      const saved = await api<Settings>('PATCH', '/tenant/settings', {
        settings: { invitationLinkDays: value },
        version: loaded.version,
      });
      setLoaded(saved);
      setMessage({ tone: 'success', text: 'Settings saved. New invitations use them.' });
    } catch (caught) {
      setConflict(caught instanceof ApiError && caught.code === 'VERSION_CONFLICT');
      setMessage({ tone: 'error', text: describeError(caught) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <Stack gap="lg" maw={640}>
      <PageHeader
        title="Organisation settings"
        description="Rules for your organisation’s people."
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
        <form
          onSubmit={(event) => void submit(event)}
          noValidate
          aria-label="Organisation settings"
        >
          <Panel
            title="Invitations"
            description="Links already sent keep the time they were sent with."
          >
            <NumberField
              label="Invitation links work for (days)"
              name="invitationLinkDays"
              value={days}
              onChange={setDays}
              min={1}
              max={14}
              description="1 to 14 days"
              disabled={!canEdit}
              {...(fieldError !== undefined && { error: fieldError })}
            />
            {canEdit && (
              <Group justify="flex-end">
                <Button type="submit" loading={busy}>
                  Save settings
                </Button>
              </Group>
            )}
          </Panel>
        </form>
      )}
    </Stack>
  );
}

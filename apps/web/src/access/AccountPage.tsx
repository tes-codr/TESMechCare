import { Group, Stack } from '@mantine/core';
import { type FormEvent, useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { BodyText, Button, Notice, PageHeader, Panel, PasswordField } from '../components';
import { ApiError, type SessionInfo, api, describeError } from './api';
import { PASSWORD_HINT } from './NewPasswordFields';
import { useSession } from './session';

// My account (architecture 10, Access): change password, and see and end active sessions.
// A password change ends every session, this one too, so the person signs in again.

function deviceName(userAgent: string | null): string {
  if (!userAgent) return 'Unknown device';
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Chrome\//.test(userAgent)
      ? 'Chrome'
      : /Firefox\//.test(userAgent)
        ? 'Firefox'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : 'Browser';
  const system = /Android/.test(userAgent)
    ? 'Android'
    : /iPhone|iPad/.test(userAgent)
      ? 'iPhone or iPad'
      : /Windows/.test(userAgent)
        ? 'Windows'
        : /Mac OS/.test(userAgent)
          ? 'Mac'
          : /Linux/.test(userAgent)
            ? 'Linux'
            : 'unknown system';
  return `${browser} on ${system}`;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });

function PasswordPanel() {
  const navigate = useNavigate();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [errors, setErrors] = useState<{ current?: string; next?: string; repeat?: string }>({});
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found = {
      ...(current === '' && { current: 'Enter your current password' }),
      ...([...next].length < 12 && { next: 'Use at least 12 characters' }),
      ...([...next].length > 256 && { next: 'Use at most 256 characters' }),
      ...(repeat !== next && { repeat: 'The two new passwords are not the same' }),
    };
    setErrors(found);
    setError(undefined);
    if (Object.keys(found).length > 0) return;
    setBusy(true);
    try {
      await api('POST', '/auth/password/change', { currentPassword: current, newPassword: next });
      void navigate('/sign-in', {
        replace: true,
        state: {
          notice:
            'Your password was changed and every session was signed out. Sign in with your new password.',
        },
      });
    } catch (caught) {
      const detail =
        caught instanceof ApiError && Array.isArray(caught.details)
          ? (caught.details as { path: string; message: string }[]).find(
              (d) => d.path === 'newPassword',
            )
          : undefined;
      if (detail) setErrors({ next: detail.message });
      else setError(describeError(caught));
    } finally {
      setCurrent('');
      setBusy(false);
    }
  }

  return (
    <Panel title="Password" description="Changing it signs you out everywhere, on this device too.">
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      <form onSubmit={(event) => void submit(event)} noValidate aria-label="Change password">
        <Stack gap="md">
          <PasswordField
            label="Current password"
            name="currentPassword"
            value={current}
            onChange={setCurrent}
            required
            {...(errors.current !== undefined && { error: errors.current })}
          />
          <PasswordField
            label="New password"
            name="newPassword"
            autoComplete="new-password"
            description={PASSWORD_HINT}
            value={next}
            onChange={setNext}
            required
            {...(errors.next !== undefined && { error: errors.next })}
          />
          <PasswordField
            label="New password again"
            name="repeatPassword"
            autoComplete="new-password"
            value={repeat}
            onChange={setRepeat}
            required
            {...(errors.repeat !== undefined && { error: errors.repeat })}
          />
          <Group justify="flex-end">
            <Button type="submit" loading={busy}>
              Change password
            </Button>
          </Group>
        </Stack>
      </form>
    </Panel>
  );
}

function SessionsPanel() {
  const [sessions, setSessions] = useState<SessionInfo[] | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [done, setDone] = useState<string | undefined>();
  const [busy, setBusy] = useState<string | undefined>();

  const load = useCallback(async () => {
    try {
      setSessions(await api<SessionInfo[]>('GET', '/auth/sessions'));
    } catch (caught) {
      setError(describeError(caught));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function end(session: SessionInfo) {
    setBusy(session.id);
    setError(undefined);
    setDone(undefined);
    try {
      await api('DELETE', `/auth/sessions/${session.id}`);
      setDone(`Signed out ${deviceName(session.userAgent)}.`);
      await load();
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <Panel
      title="Where you are signed in"
      description="Sign out any device you do not recognise or no longer use."
    >
      {error !== undefined && <Notice tone="error">{error}</Notice>}
      {done !== undefined && <Notice tone="success">{done}</Notice>}
      {sessions === undefined ? (
        <BodyText dimmed>Loading…</BodyText>
      ) : (
        <Stack gap="sm" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
          {sessions.map((s) => (
            <Group
              key={s.id}
              component="li"
              justify="space-between"
              wrap="wrap"
              gap="xs"
              data-session={s.current ? 'current' : 'other'}
            >
              <Stack gap={0}>
                <BodyText>
                  {deviceName(s.userAgent)}
                  {s.current ? ' (this device)' : ''}
                </BodyText>
                <BodyText dimmed size="sm">
                  {`Last active ${when(s.lastSeenAt)}${s.ip ? ` · ${s.ip}` : ''}`}
                </BodyText>
              </Stack>
              {!s.current && (
                <Button variant="secondary" loading={busy === s.id} onClick={() => void end(s)}>
                  Sign out
                </Button>
              )}
            </Group>
          ))}
        </Stack>
      )}
    </Panel>
  );
}

export function AccountPage() {
  const { me } = useSession();
  return (
    <Stack gap="lg" maw={720}>
      <PageHeader title="My account" description={`${me.user.name} · ${me.user.email}`} />
      <Panel title="Email address" description="You sign in with this address.">
        <BodyText>{me.user.email}</BodyText>
        <BodyText dimmed size="sm">
          It cannot be changed here yet. If it is wrong, ask your administrator.
        </BodyText>
      </Panel>
      <PasswordPanel />
      <SessionsPanel />
    </Stack>
  );
}

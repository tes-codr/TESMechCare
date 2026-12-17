import { Container, Stack } from '@mantine/core';
import { type FormEvent, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { BodyText, Button, Notice, PageHeader, Panel } from '../components';
import { ApiError, api, describeError } from './api';
import { useLinkToken } from './link-token';
import { type NewPasswordErrors, NewPasswordFields, checkNewPassword } from './NewPasswordFields';

// Reset password (M1-8). Opening the link changes nothing; the token is sent only when the
// person chooses a new password. A refused password keeps the link usable. Afterwards every
// session has ended and the person signs in again.

export function ResetPasswordPage() {
  const token = useLinkToken();
  const navigate = useNavigate();
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [errors, setErrors] = useState<NewPasswordErrors>({});
  const [error, setError] = useState<string | undefined>();
  const [linkInvalid, setLinkInvalid] = useState(token === undefined);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const found = checkNewPassword(password, repeat);
    setErrors(found);
    setError(undefined);
    if (Object.keys(found).length > 0 || !token) return;
    setBusy(true);
    try {
      await api('POST', '/auth/password/reset', { token, newPassword: password });
      void navigate('/sign-in', {
        replace: true,
        state: {
          notice:
            'Your password was changed and every session was signed out. Sign in with your new password.',
        },
      });
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'LINK_INVALID') setLinkInvalid(true);
      const detail =
        caught instanceof ApiError && Array.isArray(caught.details)
          ? (caught.details as { path: string; message: string }[]).find(
              (d) => d.path === 'newPassword',
            )
          : undefined;
      if (detail) setErrors({ password: detail.message });
      else setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Container size={420} px="md" py={{ base: 'xl', sm: 64 }}>
      <Stack gap="lg">
        <PageHeader
          title="Choose a new password"
          description="This signs you out everywhere. Then sign in with the new password."
        />
        {linkInvalid ? (
          <Notice tone="warning" title="This link cannot be used">
            It has expired, was already used, or a newer link was sent.{' '}
            <Link to="/forgot-password">Ask for a new link</Link>.
          </Notice>
        ) : (
          <>
            {error !== undefined && <Notice tone="error">{error}</Notice>}
            <Panel>
              <form
                onSubmit={(event) => void submit(event)}
                noValidate
                aria-label="Choose a new password"
              >
                <Stack gap="md">
                  <NewPasswordFields
                    password={password}
                    repeat={repeat}
                    onPassword={setPassword}
                    onRepeat={setRepeat}
                    errors={errors}
                  />
                  <Button type="submit" loading={busy} fullWidth>
                    Save the new password
                  </Button>
                </Stack>
              </form>
            </Panel>
          </>
        )}
        <BodyText size="sm">
          <Link to="/sign-in">Back to sign in</Link>
        </BodyText>
      </Stack>
    </Container>
  );
}

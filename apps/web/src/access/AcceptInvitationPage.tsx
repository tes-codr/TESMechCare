import { Container, Stack } from '@mantine/core';
import { type FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { BodyText, Button, Notice, PageHeader, Panel, TextField } from '../components';
import { ApiError, api, describeError } from './api';
import { useLinkToken } from './link-token';
import { type NewPasswordErrors, NewPasswordFields, checkNewPassword } from './NewPasswordFields';

// Accept invitation (M1-8). A new person sets a name and password; someone who already has an
// account signs in with the invited email first (the link alone never opens an account);
// someone signed in with another account is told so. Opening the link changes nothing.

interface Inspection {
  tenantName: string;
  email: string;
  account: 'new' | 'existing';
  signedInAs: 'none' | 'invitee' | 'other';
}

export function AcceptInvitationPage() {
  const token = useLinkToken();
  const navigate = useNavigate();
  const [inspection, setInspection] = useState<Inspection | undefined>();
  const [failure, setFailure] = useState<string | undefined>(token ? undefined : 'invalid');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [repeat, setRepeat] = useState('');
  const [errors, setErrors] = useState<NewPasswordErrors & { name?: string }>({});
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    api<Inspection>('POST', '/auth/invitations/inspect', { token })
      .then(setInspection)
      .catch((caught: unknown) =>
        setFailure(
          caught instanceof ApiError && caught.code === 'LINK_INVALID'
            ? 'invalid'
            : describeError(caught),
        ),
      );
  }, [token]);

  async function accept(event?: FormEvent) {
    event?.preventDefault();
    setError(undefined);
    if (inspection?.account === 'new') {
      const found = {
        ...checkNewPassword(password, repeat),
        ...(name.trim() === '' && { name: 'Enter your name' }),
      };
      setErrors(found);
      if (Object.keys(found).length > 0) return;
    }
    setBusy(true);
    try {
      const body = inspection?.account === 'new' ? { token, name, password } : { token };
      const { next } = await api<{ next: 'sign_in' | 'choose_tenant' }>(
        'POST',
        '/auth/invitations/accept',
        body,
      );
      if (next === 'sign_in') {
        void navigate('/sign-in', {
          replace: true,
          state: {
            notice: `Welcome to ${inspection?.tenantName ?? 'MachineCare'}. Your account is ready: sign in with your new password.`,
          },
        });
      } else {
        void navigate('/choose-organisation', { replace: true });
      }
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'LINK_INVALID') setFailure('invalid');
      else setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }

  async function signOutThenSignIn() {
    await api('POST', '/auth/sign-out').catch(() => undefined);
    void navigate('/sign-in', { state: { invitationToken: token } });
  }

  return (
    <Container size={460} px="md" py={{ base: 'xl', sm: 64 }}>
      <Stack gap="lg">
        <PageHeader
          title={inspection ? `Join ${inspection.tenantName}` : 'Accept your invitation'}
          {...(inspection && { description: `Invitation for ${inspection.email}` })}
        />
        {failure === 'invalid' && (
          <Notice tone="warning" title="This invitation cannot be used">
            It has expired, was already used, or a newer invitation was sent. Ask your administrator
            to send it again.
          </Notice>
        )}
        {failure !== undefined && failure !== 'invalid' && <Notice tone="error">{failure}</Notice>}
        {error !== undefined && <Notice tone="error">{error}</Notice>}
        {!inspection && failure === undefined && (
          <BodyText dimmed>Checking your invitation…</BodyText>
        )}

        {inspection?.signedInAs === 'other' && (
          <>
            <Notice tone="warning" title="You are signed in with a different account">
              {`This invitation is for ${inspection.email}. Sign out, then sign in with that address.`}
            </Notice>
            <Button onClick={() => void signOutThenSignIn()}>Sign out</Button>
          </>
        )}

        {inspection?.signedInAs !== 'other' &&
          inspection?.account === 'existing' &&
          inspection.signedInAs === 'none' && (
            <>
              <Notice tone="info">
                {`You already have a MachineCare account with ${inspection.email}. Sign in to join ${inspection.tenantName}.`}
              </Notice>
              <Button
                onClick={() => void navigate('/sign-in', { state: { invitationToken: token } })}
              >
                Sign in
              </Button>
            </>
          )}

        {inspection?.signedInAs === 'invitee' && (
          <Button loading={busy} onClick={() => void accept()}>
            {`Join ${inspection.tenantName}`}
          </Button>
        )}

        {inspection?.account === 'new' && inspection.signedInAs === 'none' && (
          <Panel description="Choose your name as others will see it, and a password.">
            <form
              onSubmit={(event) => void accept(event)}
              noValidate
              aria-label="Create your account"
            >
              <Stack gap="md">
                <TextField
                  label="Your name"
                  name="name"
                  autoComplete="name"
                  value={name}
                  onChange={setName}
                  required
                  {...(errors.name !== undefined && { error: errors.name })}
                />
                <NewPasswordFields
                  password={password}
                  repeat={repeat}
                  onPassword={setPassword}
                  onRepeat={setRepeat}
                  errors={errors}
                />
                <Button type="submit" loading={busy} fullWidth>
                  Create my account
                </Button>
              </Stack>
            </form>
          </Panel>
        )}
        <BodyText size="sm">
          <Link to="/sign-in">Go to sign in</Link>
        </BodyText>
      </Stack>
    </Container>
  );
}

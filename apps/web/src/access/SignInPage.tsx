import { Container, Stack } from '@mantine/core';
import { type FormEvent, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import {
  BodyText,
  Button,
  Notice,
  PageHeader,
  Panel,
  PasswordField,
  TextField,
} from '../components';
import { type SignInNext, api, describeError } from './api';

// Sign in (architecture 10, Access). Phone first: one column, full-width button. The email box
// and password box keep what was typed only in this page; nothing is stored or logged.

const NEXT_PATH: Record<SignInNext, string> = {
  home: '/',
  platform: '/',
  choose_tenant: '/choose-organisation',
  no_tenant: '/choose-organisation',
};

export function SignInPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as {
    notice?: string;
    invitationToken?: string;
    /** A scanned label (M2-9): back to it after signing in. Only /q/ pages, never another site. */
    returnTo?: string;
  } | null;
  const notice = state?.notice;
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [fieldErrors, setFieldErrors] = useState<{ email?: string; password?: string }>({});
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const errors = {
      ...(email.trim() === '' && { email: 'Enter your email address' }),
      ...(password === '' && { password: 'Enter your password' }),
    };
    setFieldErrors(errors);
    setError(undefined);
    if (Object.keys(errors).length > 0) return;
    setBusy(true);
    try {
      const { next } = await api<{ next: SignInNext }>('POST', '/auth/sign-in', {
        email,
        password,
      });
      setPassword('');
      // Signed in to accept an invitation: back to it, with its token kept out of the URL.
      if (state?.invitationToken) {
        void navigate('/accept-invitation', {
          replace: true,
          state: { token: state.invitationToken },
        });
      } else if (
        next === 'home' &&
        state?.returnTo &&
        /^\/q\/[A-Za-z0-9_-]+$/.test(state.returnTo)
      ) {
        void navigate(state.returnTo, { replace: true });
      } else {
        void navigate(NEXT_PATH[next], { replace: true });
      }
    } catch (caught) {
      setError(describeError(caught));
      setPassword('');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Container size={420} px="md" py={{ base: 'xl', sm: 64 }}>
      <Stack gap="lg">
        <Stack gap={0}>
          <BodyText dimmed size="sm">
            MachineCare
          </BodyText>
          <PageHeader
            title="Sign in"
            description="Use the email address your organisation invited."
          />
        </Stack>
        {notice !== undefined && <Notice tone="success">{notice}</Notice>}
        {error !== undefined && <Notice tone="error">{error}</Notice>}
        <Panel>
          <form onSubmit={(event) => void submit(event)} noValidate aria-label="Sign in">
            <Stack gap="md">
              <TextField
                label="Email address"
                name="email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={setEmail}
                required
                {...(fieldErrors.email !== undefined && { error: fieldErrors.email })}
              />
              <PasswordField
                label="Password"
                name="password"
                value={password}
                onChange={setPassword}
                required
                {...(fieldErrors.password !== undefined && { error: fieldErrors.password })}
              />
              <Button type="submit" loading={busy} fullWidth>
                Sign in
              </Button>
            </Stack>
          </form>
        </Panel>
        <BodyText size="sm">
          <Link to="/forgot-password">Forgot your password?</Link>
        </BodyText>
      </Stack>
    </Container>
  );
}

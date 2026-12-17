import { Container, Stack } from '@mantine/core';
import { type FormEvent, useState } from 'react';
import { Link } from 'react-router';
import { BodyText, Button, Notice, PageHeader, Panel, TextField } from '../components';
import { api, describeError } from './api';

// Forgot password (M1-8). The answer is the same whether or not the address has an account,
// so the page never says which; it says what happens if it does.

export function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [fieldError, setFieldError] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(undefined);
    if (email.trim() === '') {
      setFieldError('Enter your email address');
      return;
    }
    setFieldError(undefined);
    setBusy(true);
    try {
      await api('POST', '/auth/password/forgot', { email });
      setSent(true);
    } catch (caught) {
      setError(describeError(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Container size={420} px="md" py={{ base: 'xl', sm: 64 }}>
      <Stack gap="lg">
        <PageHeader
          title="Reset your password"
          description="Enter the email address you sign in with. We will send you a link to choose a new password."
        />
        {sent && (
          <Notice tone="success" title="Check your email">
            If an account uses that address, a link is on its way. It works once and expires in 30
            minutes. Nothing arrived? Check your spam folder, then try again.
          </Notice>
        )}
        {error !== undefined && <Notice tone="error">{error}</Notice>}
        <Panel>
          <form
            onSubmit={(event) => void submit(event)}
            noValidate
            aria-label="Reset your password"
          >
            <Stack gap="md">
              <TextField
                label="Email address"
                name="email"
                type="email"
                autoComplete="username"
                value={email}
                onChange={setEmail}
                required
                {...(fieldError !== undefined && { error: fieldError })}
              />
              <Button type="submit" loading={busy} fullWidth>
                Send the link
              </Button>
            </Stack>
          </form>
        </Panel>
        <BodyText size="sm">
          <Link to="/sign-in">Back to sign in</Link>
        </BodyText>
      </Stack>
    </Container>
  );
}

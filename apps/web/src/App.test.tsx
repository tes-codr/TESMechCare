import { renderToString } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { AppRoutes } from './App';
import { AppProviders } from './components';

const at = (path: string) =>
  renderToString(
    <AppProviders>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </AppProviders>,
  );

describe('App routes (M1-6)', () => {
  it('shows the sign-in form at /sign-in, with labelled fields and one heading', () => {
    const html = at('/sign-in');
    expect(html).toContain('Sign in');
    expect(html).toContain('Email address');
    expect(html).toMatch(/<input[^>]*type="password"/);
    expect(html).toMatch(/<input[^>]*autocomplete="username"/i);
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it('waits for the session before showing a signed-in page', () => {
    expect(at('/account')).toContain('Loading');
  });
});

describe('M1-8 screens', () => {
  it.each([
    ['/forgot-password', 'Reset your password', 'Send the link'],
    ['/reset-password', 'Choose a new password', 'This link cannot be used'],
    ['/accept-invitation', 'Accept your invitation', 'This invitation cannot be used'],
  ])('%s renders its heading, and a page opened without a token says so', (path, heading, text) => {
    const html = at(path);
    expect(html).toContain(heading);
    expect(html).toContain(text);
    expect(html.match(/<h1/g)).toHaveLength(1);
  });

  it('sign-in links to the forgot-password screen', () => {
    expect(at('/sign-in')).toContain('href="/forgot-password"');
  });
});

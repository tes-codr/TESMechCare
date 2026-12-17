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

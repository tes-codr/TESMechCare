import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { App } from './App';
import { AppProviders } from './components';

describe('App', () => {
  it('renders the product name inside the shared layout', () => {
    const html = renderToString(
      <AppProviders>
        <App />
      </AppProviders>,
    );
    expect(html).toContain('MachineCare');
    expect(html).toContain('Skip to main content');
  });
});

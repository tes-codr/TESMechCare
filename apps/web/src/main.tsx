// Inter, self-hosted: bundled with the app, never loaded from an outside font service (D-087).
import '@fontsource-variable/inter';
import '@mantine/core/styles.css';
import './components/tokens.css';
import './components/global.css';
import './components/components.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { AppProviders } from './components';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');

createRoot(root).render(
  <StrictMode>
    <AppProviders>
      <App />
    </AppProviders>
  </StrictMode>,
);

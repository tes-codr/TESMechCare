import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

// The API is served under /api from the same origin, so the session cookie is first-party
// and the browser's Origin header matches APP_URL (M1-6). 127.0.0.1, not localhost, so the
// proxy never tries ::1.
const api = { '/api': 'http://127.0.0.1:3000' };

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, strictPort: true, proxy: api },
  preview: { port: 5173, strictPort: true, proxy: api },
  test: {
    include: ['src/**/*.test.{ts,tsx}'],
    environment: 'node',
  },
});

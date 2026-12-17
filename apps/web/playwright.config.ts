import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

// End-to-end journeys (M1-6 onwards) against the built API and web app, on the seeded test
// database (`pnpm --filter @machinecare/api seed machinecare_test` first). Seed passwords come
// from .env (made by `pnpm setup:local`) and must never appear in traces, screenshots or logs:
// traces and video are off, no screenshot is taken on failure, passwords are typed only
// through e2e/secrets.ts, and e2e/check-no-secrets.mjs scans every output afterwards.

const envFile = resolve(import.meta.dirname, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  testDir: 'e2e',
  outputDir: 'test-results',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: [['list']],
  use: {
    baseURL: 'http://localhost:5173',
    trace: 'off',
    video: 'off',
    screenshot: 'off',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: [
    {
      command: 'pnpm --filter @machinecare/api start:local',
      url: 'http://127.0.0.1:3000/api/v1/health',
      env: { APP_ENV: 'test', LOCAL_DATABASE: 'machinecare_test', API_PORT: '3000' },
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'pnpm --filter @machinecare/web preview',
      url: 'http://localhost:5173/sign-in',
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});

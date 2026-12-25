import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// The pilot data trial (M2-12): `pnpm --filter @machinecare/api pilot-trial`. Like the database
// tests, against machinecare_test only, but run on request: it imports 2,000 machines and
// times the screens, which is too slow for every check.
const envFile = resolve(import.meta.dirname, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  test: {
    include: ['src/**/*.trial.ts'],
    globalSetup: ['src/common/db/testing/require-database.ts'],
    allowOnly: false,
    passWithNoTests: false,
    environment: 'node',
    fileParallelism: false,
    testTimeout: 900_000,
    hookTimeout: 120_000,
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});

import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// Tests against the real PostgreSQL from docker-compose.yml, with the migrations applied.
// Locally the database passwords come from the repo's .env (created by `pnpm setup:local`);
// in CI from a `.env` made by `pnpm setup:local` in the job. Files run one after another because
// they share one database. The run fails, never skips, when the database is unreachable.
const envFile = resolve(import.meta.dirname, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    globalSetup: ['src/common/db/testing/require-database.ts'],
    allowOnly: false,
    passWithNoTests: false,
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60_000,
  },
  // As in vitest.config.ts: SWC emits the decorator metadata Nest's injection needs.
  plugins: [swc.vite({ module: { type: 'es6' } })],
});

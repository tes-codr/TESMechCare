import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';

// Tests against the real PostgreSQL from docker-compose.yml, with the migrations applied.
// Locally the database passwords come from the repo's .env (created by `pnpm setup:local`);
// in CI they come from the environment. Files run one after another because they share one
// database.
const envFile = resolve(import.meta.dirname, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

export default defineConfig({
  test: {
    include: ['src/**/*.db.test.ts'],
    environment: 'node',
    fileParallelism: false,
    testTimeout: 60_000,
  },
});

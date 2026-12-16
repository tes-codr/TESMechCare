import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC compiles the decorators and emits the type metadata that Nest's dependency
// injection needs; Vitest's default transformer does not.
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    testTimeout: 20_000,
    // Database tests need the local PostgreSQL; they run with `pnpm test:db`.
    exclude: ['src/**/*.db.test.ts'],
    environment: 'node',
  },
  plugins: [swc.vite({ module: { type: 'es6' } })],
});

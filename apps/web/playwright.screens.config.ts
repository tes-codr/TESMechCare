import { defineConfig } from '@playwright/test';
import journeys from './playwright.config.js';

// Screenshots for design reviews (UI refresh): the same servers, test database and rules as
// the journeys (no traces, no video, passwords typed only through e2e/secrets.ts, every output
// scanned by e2e:check), but only the *.screens.ts files, which check nothing and are never
// part of `pnpm e2e`. Run after the journeys, so the test database has machines:
//   pnpm --filter @machinecare/web exec playwright test -c playwright.screens.config.ts
// SCREENS_LABEL (for example before or after) names the images in test-results/screens.
export default defineConfig({ ...journeys, testMatch: '*.screens.ts' });

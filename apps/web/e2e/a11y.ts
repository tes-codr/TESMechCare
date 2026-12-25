import AxeBuilder from '@axe-core/playwright';
import { type Page, expect } from '@playwright/test';

// Accessibility check for the journeys (UI refresh, D-087): axe with the WCAG 2.1 A and AA rules
// on the page as it is now. No serious or critical issue may remain. The failure message names
// the rule and the elements, never field values, so it can never show a password.

const SERIOUS = new Set(['serious', 'critical']);

export async function expectAccessible(page: Page, where = page.url()): Promise<void> {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const issues = results.violations
    .filter((v) => SERIOUS.has(v.impact ?? ''))
    .map((v) => `${v.id} (${v.impact}): ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`);
  expect(issues, `Accessibility issues on ${new URL(where).pathname}`).toEqual([]);
}

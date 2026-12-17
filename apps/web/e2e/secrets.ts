import type { Locator } from '@playwright/test';

// Seed passwords for the journeys, from .env (loaded by playwright.config.ts). They are typed
// only through typeSecret(), whose errors never carry the value, so a failing test cannot print
// a password. Names, never values, appear in messages.

export function seedPassword(name: 'SEED_USER_PASSWORD' | 'SEED_TES_ADMIN_PASSWORD'): string {
  const value = process.env[name];
  if (!value || value === 'CHANGE_ME') throw new Error(`Missing environment variable ${name}`);
  return value;
}

export async function typeSecret(field: Locator, value: string): Promise<void> {
  try {
    await field.fill(value);
  } catch {
    throw new Error('Could not type into the password field (value withheld)');
  }
}

import {
  createTenantSchema,
  newPersonSchema,
  profilePatchSchema,
  tenantSettingsPatchSchema,
} from '@machinecare/shared';
import { describe, expect, it } from 'vitest';
import { check } from './validate';

// M2-1: the web forms check with the same schemas the API uses.

describe('forms check with the shared schemas (M2-1)', () => {
  it('Add person: field errors by name, and the parsed value when valid', () => {
    const bad = check(newPersonSchema, { id: 'x', name: '', email: 'not-an-email', roles: [] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(Object.keys(bad.errors).sort()).toEqual(['email', 'id', 'name', 'roles']);
    const good = check(newPersonSchema, {
      id: '0b7d3a2e-6c1f-4d8a-9b3e-2f4a5c6d7e8f',
      name: 'Ravi Kumar',
      email: 'ravi@example.test',
      phone: '+91 98765 43210',
      roles: ['engineer'],
    });
    expect(good).toMatchObject({ ok: true, data: { phone: '+919876543210' } });
  });

  it('Create tenant: nested first-admin fields use dotted paths', () => {
    const result = check(createTenantSchema, {
      id: '0b7d3a2e-6c1f-4d8a-9b3e-2f4a5c6d7e8f',
      name: 'Acme',
      modules: ['REGISTRY'],
      firstAdmin: { name: 'A', email: 'nope' },
    });
    expect(result.ok ? {} : result.errors).toHaveProperty(['firstAdmin.email']);
  });

  it('Company profile refuses status and modules, as the API does', () => {
    expect(check(profilePatchSchema, { version: 1, status: 'suspended' }).ok).toBe(false);
    expect(check(profilePatchSchema, { version: 1, name: 'Acme Machines' }).ok).toBe(true);
  });

  it('Organisation settings: invitation links 1 to 14 days', () => {
    expect(check(tenantSettingsPatchSchema, { invitationLinkDays: 15 }).ok).toBe(false);
    expect(check(tenantSettingsPatchSchema, { invitationLinkDays: 14 }).ok).toBe(true);
  });
});

import { configurationPutSchema, newMachineSchema } from '@machinecare/shared';
import { describe, expect, it } from 'vitest';
import { check } from '../forms/validate';
import { serialOwner, serialText, statusOf } from './machines';

// M2-6: the machine forms check with the shared schemas, and the list shows the status people
// need first.

const uuid = () => crypto.randomUUID();

describe('machine screens (M2-6)', () => {
  it('FR-MCH-002: Register machine needs a serial or a reason, never both', () => {
    const base = { id: uuid(), modelId: uuid(), customerId: uuid(), siteId: uuid() };
    const neither = check(newMachineSchema, base);
    expect(neither.ok).toBe(false);
    if (!neither.ok) expect(neither.errors['serial']).toBeDefined();
    const both = check(newMachineSchema, { ...base, serial: 'A1', serialMissingReason: 'Plate' });
    expect(both.ok).toBe(false);
    expect(check(newMachineSchema, { ...base, serial: 'A1' }).ok).toBe(true);
    expect(check(newMachineSchema, { ...base, serialMissingReason: 'Plate missing' }).ok).toBe(
      true,
    );
  });

  it('FR-MCH-004: a configuration value is never empty, so empty only ever means removed', () => {
    const empty = check(configurationPutSchema, {
      version: 1,
      entries: [{ name: 'Firmware', value: '' }],
    });
    expect(empty.ok).toBe(false);
    const twice = check(configurationPutSchema, {
      version: 1,
      entries: [
        { name: 'Firmware', value: '1' },
        { name: 'firmware', value: '2' },
      ],
    });
    expect(twice.ok).toBe(false);
  });

  it('shows approval until a machine is approved, then its life cycle', () => {
    expect(statusOf({ approvalStatus: 'pending', lifecycleStatus: 'registered' })).toBe('pending');
    expect(statusOf({ approvalStatus: 'approved', lifecycleStatus: 'installed' })).toBe(
      'installed',
    );
    expect(serialText({ serial: null, serialMissingReason: 'Plate missing' })).toBe(
      'No serial (Plate missing)',
    );
  });

  it('D-078: a refused serial links to its machine only when the API gives the ID', () => {
    expect(serialOwner({ machineId: 'abc', lifecycleStatus: 'retired' })).toBe('abc');
    expect(serialOwner({ machineId: null })).toBeNull();
    expect(serialOwner(null)).toBeNull();
  });
});

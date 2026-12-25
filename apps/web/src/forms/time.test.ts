import { describe, expect, it } from 'vitest';
import { nowInZone, zonedToIso } from './time';

// M2-8 follow-up: "Read at" is typed in the company's time zone, whatever the device's zone.

describe('date-and-time fields in the company time zone', () => {
  it('reads the wall time in the given zone', () => {
    expect(zonedToIso('2026-12-24T18:30', 'Asia/Kolkata')).toBe('2026-12-24T13:00:00.000Z');
    expect(zonedToIso('2026-07-01T09:00', 'Europe/London')).toBe('2026-07-01T08:00:00.000Z');
    expect(zonedToIso('', 'Asia/Kolkata')).toBe('');
  });

  it('gives now as a wall time in the zone', () => {
    expect(nowInZone('Asia/Kolkata', new Date('2026-12-24T13:00:00Z'))).toBe('2026-12-24T18:30');
  });
});

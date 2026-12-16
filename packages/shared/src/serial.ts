import { z } from 'zod';

const serialInput = z.string().max(200);

/**
 * Normalised serial number used by the uniqueness rule (OD-15): trimmed, upper case,
 * all whitespace removed. Returns null when nothing is left, so a blank serial never
 * takes part in the unique rule. The serial as entered is stored separately.
 */
export function normaliseSerial(raw: string): string | null {
  const normalised = serialInput.parse(raw).replace(/\s+/g, '').toUpperCase();
  return normalised === '' ? null : normalised;
}

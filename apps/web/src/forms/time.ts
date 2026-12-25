// Date-and-time fields in the company's time zone (M2-8 follow-up): a person types the wall time
// on the machine's clock, in the company's zone, whatever zone their own device is in.

/** The zone's offset from UTC, in minutes, at this instant. */
function offsetMinutes(instant: number, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  const asUtc = Date.UTC(
    get('year'),
    get('month') - 1,
    get('day'),
    get('hour'),
    get('minute'),
    get('second'),
  );
  return Math.round((asUtc - instant) / 60_000);
}

/** "2026-12-24T18:30" read in `timeZone`, as an ISO instant; empty or invalid gives ''. */
export function zonedToIso(wallTime: string, timeZone: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(wallTime);
  if (!match) return '';
  const [, y, mo, d, h, mi] = match.map(Number) as [number, number, number, number, number, number];
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  // Twice, so a wall time near a daylight-saving change settles on the right offset.
  let instant = guess - offsetMinutes(guess, timeZone) * 60_000;
  instant = guess - offsetMinutes(instant, timeZone) * 60_000;
  return new Date(instant).toISOString();
}

/** Now as the value of a date-and-time field, in `timeZone`. */
export function nowInZone(timeZone: string, now: Date = new Date()): string {
  const shifted = new Date(now.getTime() + offsetMinutes(now.getTime(), timeZone) * 60_000);
  return shifted.toISOString().slice(0, 16);
}

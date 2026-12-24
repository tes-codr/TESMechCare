import { IMPORT_MAX_BYTES, IMPORT_MAX_ROWS } from '@machinecare/shared';
import { parse } from 'csv-parse/sync';

// Reading an import file (M2-10 rule 1): UTF-8 with or without a byte-order mark, comma
// separated, the first row the column names. Anything else is refused with words the person
// can act on. At most 20 MB and 5,000 data rows.

/** The whole file is refused; nothing is imported. */
export class ImportFileError extends Error {}

const NOT_UTF8 =
  'This file is not UTF-8 text. In your spreadsheet program choose "Save as" and the type "CSV UTF-8 (comma delimited)", then upload it again.';

export function decodeCsv(bytes: Buffer): string {
  if (bytes.length > IMPORT_MAX_BYTES) {
    throw new ImportFileError('The file is larger than 20 MB. Split it into smaller files.');
  }
  // UTF-16 and UTF-32 files start with their own byte-order marks.
  if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    throw new ImportFileError(NOT_UTF8);
  }
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
    if (text.includes('\u0000')) throw new ImportFileError(NOT_UTF8);
    return text;
  } catch (error) {
    if (error instanceof ImportFileError) throw error;
    throw new ImportFileError(NOT_UTF8);
  }
}

export interface CsvRow {
  /** As a spreadsheet numbers it: the first row (column names) is 1. */
  number: number;
  values: Record<string, string>;
  /** The values as written, for the error report. */
  raw: string[];
  columnCount: number;
}

export function parseCsv(text: string): { header: string[]; rows: CsvRow[] } {
  let records: string[][];
  try {
    records = parse(text, {
      bom: true,
      relax_column_count: true,
      skip_empty_lines: true,
    }) as string[][];
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new ImportFileError(`The file could not be read as CSV: ${reason}`);
  }
  const [first, ...data] = records;
  if (!first) throw new ImportFileError('The file is empty.');
  if (data.length > IMPORT_MAX_ROWS) {
    throw new ImportFileError(
      `The file has ${data.length} rows; at most ${IMPORT_MAX_ROWS} are imported at once. Split it into smaller files.`,
    );
  }
  const header = first.map((h) => h.trim().toLowerCase());
  const rows = data.map((raw, i) => ({
    number: i + 2,
    raw,
    columnCount: raw.length,
    values: Object.fromEntries(header.map((h, j) => [h, (raw[j] ?? '').trim()])),
  }));
  return { header, rows };
}

/** Dates in the tenant's format (D-077: default DD-MM-YYYY), as YYYY-MM-DD; undefined if invalid. */
export function parseDate(value: string, format: string): string | undefined {
  const parts = value.split(/[-/.]/);
  if (parts.length !== 3) return undefined;
  const order = format.split(/[-/]/);
  const pick = (key: string) => parts[order.indexOf(key)] ?? '';
  const [y, m, d] = [pick('YYYY'), pick('MM'), pick('DD')].map(Number) as [number, number, number];
  if (!Number.isInteger(y) || y < 1900 || y > 2100) return undefined;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return undefined;
  }
  return date.toISOString().slice(0, 10);
}

/** A cell a spreadsheet would run as a formula gets an apostrophe in front (export rule 5). */
export function safeCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** One CSV line; quotes where needed. */
export function csvLine(values: readonly string[]): string {
  return values.map((v) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join(',');
}

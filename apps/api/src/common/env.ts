/**
 * Reads a required environment variable. A missing or placeholder value stops with an error
 * that names the variable and never shows a value (D-065).
 */
export function requireEnv(name: string, env: NodeJS.ProcessEnv = process.env): string {
  const value = env[name];
  if (value === undefined || value === '' || value === 'CHANGE_ME') {
    throw new Error(`Missing environment variable ${name}`);
  }
  return value;
}

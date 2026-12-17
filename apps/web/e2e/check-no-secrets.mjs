// After the Playwright run: fails if a seed password appears in any Playwright output (test
// results, reports, and the saved console log given as an argument). Prints only pass or fail
// and the file names, never a value. Usage: node e2e/check-no-secrets.mjs [log file ...]
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const envFile = resolve(root, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const secrets = ['SEED_USER_PASSWORD', 'SEED_TES_ADMIN_PASSWORD']
  .map((name) => process.env[name])
  .filter((value) => value && value !== 'CHANGE_ME');
if (secrets.length !== 2) {
  console.error('Seed passwords are not set; nothing to check against.');
  process.exit(1);
}

const files = [];
const walk = (path) => {
  if (!existsSync(path)) return;
  if (statSync(path).isDirectory()) readdirSync(path).forEach((name) => walk(join(path, name)));
  else files.push(path);
};
['test-results', 'playwright-report', 'blob-report'].forEach((dir) => walk(resolve(root, dir)));
process.argv.slice(2).forEach((file) => walk(resolve(file)));

// Text and binary (screenshots, archives) alike, as raw bytes and as UTF-16.
const found = files.filter((file) => {
  const bytes = readFileSync(file);
  return secrets.some(
    (secret) =>
      bytes.includes(Buffer.from(secret, 'utf8')) || bytes.includes(Buffer.from(secret, 'utf16le')),
  );
});
if (found.length > 0) {
  console.error(
    `Seed password found in Playwright output:\n${found.map((f) => `  - ${f}`).join('\n')}`,
  );
  process.exit(1);
}
console.log(`No seed password in ${files.length} Playwright output files.`);

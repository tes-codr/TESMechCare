// Fails when a file that would be committed contains a password or key value (D-065).
// Usage: node scripts/check-secrets.mjs [folder ...]
// Without arguments it checks every file git would commit (tracked plus untracked, not ignored).
// Allowed values: CHANGE_ME, ${VAR} or $VAR references, and psql variables such as :'name'.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';

// Binary files, the lockfile, and this file (its patterns describe what they look for).
const SKIP =
  /\.(docx|png|jpe?g|ico|lockb)$|(^|\/)pnpm-lock\.yaml$|(^|\/)scripts\/check-secrets\.mjs$/;

// Each pattern captures the value in group "value".
const PATTERNS = [
  // SQL password literal in single quotes.
  /PASSWORD\s+'(?<value>[^']*)'/gi,
  // Assignments to names ending in PASSWORD, SECRET or _KEY, and S3-style key fields.
  // (?!') skips psql variables, which are written with a colon before a quoted name.
  /(?:PASSWORD|SECRET|_KEY|ACCESS_KEY_ID|accessKey|secretKey)["']?\s*[:=](?!')\s*["']?(?<value>[^"'\s,]+)/g,
  // Password inside a connection URL (scheme, user, colon, password, at-sign).
  /:\/\/[^\s:@/]+:(?<value>[^\s@/]+)@/g,
];

function allowed(value) {
  return (
    value === 'CHANGE_ME' ||
    /^\$\{[A-Z0-9_]+(:[?-][^}]*)?\}$/.test(value) ||
    /^\$[A-Z0-9_]+$/.test(value) ||
    /^:'[a-z_]+'$/.test(value) ||
    // Code that reads a value instead of containing one.
    /^(process\.env|env\(|requireEnv\(|requireVar\(|`?\$\{)/.test(value)
  );
}

function filesToCheck(args) {
  if (args.length === 0) {
    const out = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
      encoding: 'utf8',
    });
    return out.split('\n').filter(Boolean);
  }
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else files.push(path);
    }
  };
  args.forEach((dir) => walk(resolve(dir)));
  return files;
}

const findings = [];
for (const file of filesToCheck(process.argv.slice(2))) {
  const shown = relative(process.cwd(), file).replaceAll('\\', '/');
  if (SKIP.test(shown)) continue;
  // Deleted but not yet staged: listed by git, but nothing left to commit.
  if (!existsSync(file)) continue;
  const lines = readFileSync(file, 'utf8').split(/\r?\n/);
  lines.forEach((line, index) => {
    for (const pattern of PATTERNS) {
      for (const match of line.matchAll(pattern)) {
        const value = match.groups?.value ?? '';
        if (value !== '' && !allowed(value)) {
          // Report where, never the value itself.
          findings.push(`${shown}:${index + 1}: possible secret value`);
        }
      }
    }
  });
}

if (findings.length > 0) {
  console.error(
    `Secret check failed:\n${[...new Set(findings)].map((f) => `  - ${f}`).join('\n')}`,
  );
  process.exit(1);
}
console.log('Secret check passed: no password or key values found.');

import { execFileSync, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { AuthEmailKeyring } from './auth-email/keyring.js';
import { requireEnv } from './env.js';

// Local tooling from D-065: required variables, `pnpm setup:local` and the secret check.

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../../..');
const temporary: string[] = [];
const tempDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'machinecare-tooling-'));
  temporary.push(dir);
  return dir;
};

afterEach(() => {
  temporary.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }));
});

describe('requireEnv', () => {
  it('names a missing variable without showing any value', () => {
    expect(() => requireEnv('MC_APP_PASSWORD', {})).toThrow(
      'Missing environment variable MC_APP_PASSWORD',
    );
    expect(() => requireEnv('MC_APP_PASSWORD', { MC_APP_PASSWORD: 'CHANGE_ME' })).toThrow(
      /^Missing environment variable MC_APP_PASSWORD$/,
    );
  });

  it('returns a set value', () => {
    expect(requireEnv('X', { X: 'value-1' })).toBe('value-1');
  });
});

describe('pnpm setup:local', () => {
  /** A copy of the script next to its own .env.example, so the real repo is never touched. */
  function sandbox(): string {
    const root = tempDir();
    mkdirSync(join(root, 'scripts'));
    cpSync(join(repoRoot, 'scripts/setup-local.mjs'), join(root, 'scripts/setup-local.mjs'));
    cpSync(join(repoRoot, '.env.example'), join(root, '.env.example'));
    return root;
  }

  const run = (root: string, ...args: string[]) =>
    spawnSync(process.execPath, [join(root, 'scripts/setup-local.mjs'), ...args], {
      cwd: root,
      encoding: 'utf8',
      env: { PATH: process.env['PATH'] ?? '' },
    });

  // Every assertion below compares true/false or counts, so a failure can never print the
  // generated .env or any value from it.
  it('creates .env with random values, writes the S3 key file and the Mailpit login, and never prints a value', () => {
    const root = sandbox();
    const result = run(root);
    expect(result.status).toBe(0);

    const example = readFileSync(join(root, '.env.example'), 'utf8');
    const env = readFileSync(join(root, '.env'), 'utf8');
    const placeholderNames = [...example.matchAll(/^([A-Z][A-Z0-9_]*)=CHANGE_ME$/gm)].map(
      (m) => m[1] ?? '',
    );
    const generated = new Map(
      [...env.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)]
        .filter((m) => placeholderNames.includes(m[1] ?? ''))
        .map((m) => [m[1] ?? '', m[2] ?? '']),
    );
    const values = [...generated.values()];
    const output = result.stdout + result.stderr;

    expect(placeholderNames.length).toBe(14);
    expect(/^[A-Z][A-Z0-9_]*=CHANGE_ME$/m.test(env)).toBe(false);
    expect(generated.size).toBe(placeholderNames.length);
    expect(values.every((value) => value.length > 0)).toBe(true);
    expect(new Set(values).size).toBe(values.length);
    expect(values.some((value) => output.includes(value))).toBe(false);

    // The S3 key file carries exactly the two S3 values from .env.
    const s3Text = readFileSync(join(root, 'docker/seaweedfs/s3.json'), 'utf8');
    const s3Values = ['S3_ACCESS_KEY_ID', 'S3_SECRET_ACCESS_KEY'].map((n) => generated.get(n));
    expect(s3Values.every((value) => value !== undefined && s3Text.includes(value))).toBe(true);

    // Mailpit's login file is exactly the SMTP login from .env (D-086).
    const mailpitText = readFileSync(join(root, 'docker/mailpit/auth.txt'), 'utf8');
    expect(
      mailpitText ===
        `${generated.get('SMTP_USER')}:${generated.get('SMTP_PASSWORD')}
`,
    ).toBe(true);

    // The auth email keyring is a valid one-key keyring (D-069).
    const keyring = AuthEmailKeyring.parse(generated.get('AUTH_EMAIL_KEYS') ?? '');
    expect(keyring.currentKeyId).toBe('k1');
  });

  it('refuses to overwrite an existing .env', () => {
    const root = sandbox();
    writeFileSync(join(root, '.env'), 'KEEP=me\n');
    const result = run(root);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('.env already exists');
    expect(readFileSync(join(root, '.env'), 'utf8')).toBe('KEEP=me\n');
  });

  describe('add-missing', () => {
    const assignments = (text: string) =>
      new Map(
        [...text.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gm)].map((m) => [m[1] ?? '', m[2] ?? '']),
      );

    /** An older .env: two secrets and one setting kept, one kept as CHANGE_ME, the rest absent. */
    function olderEnv(root: string): { before: string; kept: Map<string, string> } {
      const kept = new Map([
        ['MC_APP_PASSWORD', randomBytes(18).toString('base64url')],
        ['MC_OWNER_PASSWORD', randomBytes(18).toString('base64url')],
        ['API_PORT', '4000'],
        ['MC_AUTH_PASSWORD', 'CHANGE_ME'],
      ]);
      // No final newline, to prove the appended block starts on its own line.
      const before = [...kept].map(([n, v]) => `${n}=${v}`).join('\n');
      writeFileSync(join(root, '.env'), before);
      return { before, kept };
    }

    // True/false and counts only, so a failure never prints a value from .env.
    it('appends only the missing variables, changes nothing already there and prints no value', () => {
      const root = sandbox();
      const { before, kept } = olderEnv(root);
      const result = run(root, '--add-missing');
      expect(result.status).toBe(0);

      const after = readFileSync(join(root, '.env'), 'utf8');
      const example = assignments(readFileSync(join(root, '.env.example'), 'utf8'));
      const values = assignments(after);
      const output = result.stdout + result.stderr;

      // Existing text is an unchanged prefix, including the kept CHANGE_ME and the setting.
      expect(after.startsWith(`${before}\n`)).toBe(true);
      expect([...kept].every(([name, value]) => values.get(name) === value)).toBe(true);
      // Every example variable is now assigned exactly once.
      expect([...example.keys()].every((name) => values.has(name))).toBe(true);
      const counts = [...after.matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map((m) => m[1]);
      expect(counts.length).toBe(new Set(counts).size);
      // Added secrets are random and distinct; added settings copy the example.
      const added = [...example].filter(([name]) => !kept.has(name));
      const secrets = added.filter(([, v]) => v === 'CHANGE_ME').map(([n]) => values.get(n) ?? '');
      const settings = added.filter(([, v]) => v !== 'CHANGE_ME');
      // 14 placeholders, minus the three already in .env (one of them still CHANGE_ME).
      expect(secrets.length).toBe(11);
      expect(secrets.every((v) => v.length >= 32 && v !== 'CHANGE_ME')).toBe(true);
      expect(new Set(secrets).size).toBe(secrets.length);
      expect(settings.every(([name, value]) => values.get(name) === value)).toBe(true);
      // Names are printed, values never (old or new).
      expect(output).toContain('SEED_USER_PASSWORD');
      expect(
        [...secrets, ...kept.values()].some(
          (v) => v !== 'CHANGE_ME' && v !== '4000' && output.includes(v),
        ),
      ).toBe(false);
    });

    it('adds nothing the second time and leaves the file byte for byte the same', () => {
      const root = sandbox();
      olderEnv(root);
      expect(run(root, 'add-missing').status).toBe(0);
      const first = readFileSync(join(root, '.env'), 'utf8');
      const again = run(root, 'add-missing');
      expect(again.status).toBe(0);
      expect(again.stdout).toContain('nothing added');
      expect(readFileSync(join(root, '.env'), 'utf8') === first).toBe(true);
    });

    it('refuses without an existing .env and creates nothing', () => {
      const root = sandbox();
      const result = run(root, 'add-missing');
      expect(result.status).toBe(1);
      expect(result.stderr).toContain('.env not found');
      expect(
        spawnSync(process.execPath, [
          '-e',
          `process.exit(require('fs').existsSync(${JSON.stringify(join(root, '.env'))}) ? 1 : 0)`,
        ]).status,
      ).toBe(0);
    });
  });
});

describe('pnpm check:secrets', () => {
  const scan = (dir: string) =>
    spawnSync(process.execPath, [join(repoRoot, 'scripts/check-secrets.mjs'), dir], {
      cwd: repoRoot,
      encoding: 'utf8',
    });

  it('catches a real-looking value and never prints it', () => {
    const dir = tempDir();
    // Built at run time, so this test file itself contains no secret-looking value.
    const value = randomBytes(18).toString('base64url');
    writeFileSync(join(dir, 'compose.yml'), `POSTGRES_PASSWORD: ${value}\n`);
    writeFileSync(join(dir, 'roles.sql'), `CREATE ROLE x PASSWORD '${value}';\n`);
    writeFileSync(join(dir, 'url.txt'), `postgresql://mc_app:${value}@127.0.0.1:54320/db\n`);
    const result = scan(dir);
    expect(result.status).toBe(1);
    expect(result.stderr.match(/possible secret value/g)?.length).toBe(3);
    // True/false only, so a failure cannot print the value.
    expect((result.stdout + result.stderr).includes(value)).toBe(false);
  });

  it('allows CHANGE_ME, variable references and psql variables', () => {
    const dir = tempDir();
    writeFileSync(
      join(dir, 'ok.txt'),
      [
        'MC_APP_PASSWORD=CHANGE_ME',
        'POSTGRES_PASSWORD: ${POSTGRES_PASSWORD:?}',
        'S3_SECRET_ACCESS_KEY=$S3_SECRET_ACCESS_KEY',
        "CREATE ROLE x LOGIN PASSWORD :'app_password';",
        'postgresql://mc_app:CHANGE_ME@127.0.0.1:54320/db',
      ].join('\n'),
    );
    expect(scan(dir).status).toBe(0);
  });

  it('finds nothing in the files git would commit', () => {
    const result = execFileSync(process.execPath, [join(repoRoot, 'scripts/check-secrets.mjs')], {
      cwd: repoRoot,
      encoding: 'utf8',
    });
    expect(result).toContain('Secret check passed');
  });
});

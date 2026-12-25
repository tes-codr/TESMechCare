// Local set-up (D-065).
//   node scripts/setup-local.mjs              create .env from .env.example, then the S3 key file
//   node scripts/setup-local.mjs add-missing  append variables that .env.example has and .env
//                                             lacks (also accepted as --add-missing)
//   node scripts/setup-local.mjs s3-config    regenerate docker/seaweedfs/s3.json from .env
//   node scripts/setup-local.mjs mailpit-auth regenerate docker/mailpit/auth.txt from .env
// Every CHANGE_ME in .env.example becomes a random value. Values are never printed, and an
// existing .env is never overwritten: add-missing only appends, and never changes or reads
// out a line that is already there.
import { randomBytes } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const envPath = resolve(root, '.env');
const examplePath = resolve(root, '.env.example');
const s3ConfigPath = resolve(root, 'docker/seaweedfs/s3.json');
const mailpitAuthPath = resolve(root, 'docker/mailpit/auth.txt');

function fail(message) {
  console.error(message);
  process.exit(1);
}

/**
 * Random values: base64 for the MFA key (32 bytes), a one-key keyring `k1:<base64 32 bytes>`
 * for AUTH_EMAIL_KEYS (D-069), URL-safe text for everything else.
 */
function randomValue(name) {
  if (name === 'MFA_ENCRYPTION_KEY') return randomBytes(32).toString('base64');
  if (name === 'AUTH_EMAIL_KEYS') return `k1:${randomBytes(32).toString('base64')}`;
  return randomBytes(24).toString('base64url');
}

function createEnv() {
  if (existsSync(envPath)) {
    fail('.env already exists; it was not changed. Delete it first to create a new one.');
  }
  const generated = [];
  const content = readFileSync(examplePath, 'utf8').replace(
    /^([A-Z][A-Z0-9_]*)=CHANGE_ME$/gm,
    (_line, name) => {
      generated.push(name);
      return `${name}=${randomValue(name)}`;
    },
  );
  writeFileSync(envPath, content, { flag: 'wx', mode: 0o600 });
  console.log(`Created .env with ${generated.length} random values: ${generated.join(', ')}.`);
}

const ASSIGNMENT = /^([A-Z][A-Z0-9_]*)=(.*)$/gm;

/**
 * Appends every variable from .env.example that .env does not assign, with a random value for
 * CHANGE_ME and the example's value otherwise. Existing lines are never rewritten (the file is
 * opened for appending only), even when their value is empty or CHANGE_ME.
 */
function addMissing() {
  if (!existsSync(envPath)) fail('.env not found. Run `pnpm setup:local` first.');
  const current = readFileSync(envPath, 'utf8');
  const present = new Set([...current.matchAll(ASSIGNMENT)].map((m) => m[1]));
  const missing = [...readFileSync(examplePath, 'utf8').matchAll(ASSIGNMENT)].filter(
    ([, name]) => !present.has(name),
  );
  if (missing.length === 0) {
    console.log('.env already has every variable from .env.example; nothing added.');
    return;
  }
  const lines = missing.map(([, name, value]) =>
    value === 'CHANGE_ME' ? `${name}=${randomValue(name)}` : `${name}=${value}`,
  );
  const separator = current.length === 0 || current.endsWith('\n') ? '' : '\n';
  appendFileSync(
    envPath,
    `${separator}\n# Added by \`pnpm setup:local add-missing\` (values from .env.example; CHANGE_ME randomised)\n${lines.join('\n')}\n`,
  );
  console.log(
    `Added ${missing.length} missing variables to .env: ${missing.map(([, name]) => name).join(', ')}.`,
  );
}

function readEnv() {
  if (!existsSync(envPath)) fail('.env not found. Run `pnpm setup:local` first.');
  process.loadEnvFile(envPath);
  return process.env;
}

function requireVar(env, name) {
  const value = env[name];
  if (!value || value === 'CHANGE_ME') fail(`Missing environment variable ${name} in .env`);
  return value;
}

function writeS3Config() {
  const env = readEnv();
  const config = {
    identities: [
      {
        name: 'machinecare-local',
        credentials: [
          {
            accessKey: requireVar(env, 'S3_ACCESS_KEY_ID'),
            secretKey: requireVar(env, 'S3_SECRET_ACCESS_KEY'),
          },
        ],
        actions: ['Read', 'Write', 'List', 'Tagging', 'Admin'],
      },
    ],
  };
  mkdirSync(dirname(s3ConfigPath), { recursive: true });
  writeFileSync(s3ConfigPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  console.log('Wrote docker/seaweedfs/s3.json from .env (ignored by git).');
}

/** Mailpit's login file (`user:password`), so local SMTP works as on a server: with a login. */
function writeMailpitAuth() {
  const env = readEnv();
  const line = `${requireVar(env, 'SMTP_USER')}:${requireVar(env, 'SMTP_PASSWORD')}`;
  mkdirSync(dirname(mailpitAuthPath), { recursive: true });
  writeFileSync(mailpitAuthPath, `${line}\n`, { mode: 0o600 });
  console.log('Wrote docker/mailpit/auth.txt from .env (ignored by git).');
}

const command = process.argv[2];
if (command === undefined) {
  createEnv();
  writeS3Config();
  writeMailpitAuth();
} else if (command === 'add-missing' || command === '--add-missing') {
  addMissing();
  // A login added by add-missing needs Mailpit's file; an existing file is left as it is.
  if (!existsSync(mailpitAuthPath)) writeMailpitAuth();
} else if (command === 's3-config') {
  writeS3Config();
} else if (command === 'mailpit-auth') {
  writeMailpitAuth();
} else {
  fail(
    `Unknown command "${command}". Use no argument, "add-missing", "s3-config" or "mailpit-auth".`,
  );
}

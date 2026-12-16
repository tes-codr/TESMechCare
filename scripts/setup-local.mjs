// Local set-up (D-065).
//   node scripts/setup-local.mjs            create .env from .env.example, then the S3 key file
//   node scripts/setup-local.mjs s3-config  regenerate docker/seaweedfs/s3.json from .env
// Every CHANGE_ME in .env.example becomes a random value. Values are never printed, and an
// existing .env is never overwritten.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const envPath = resolve(root, '.env');
const examplePath = resolve(root, '.env.example');
const s3ConfigPath = resolve(root, 'docker/seaweedfs/s3.json');

function fail(message) {
  console.error(message);
  process.exit(1);
}

/** Random values: base64 for the MFA key (32 bytes), URL-safe text for everything else. */
function randomValue(name) {
  return name === 'MFA_ENCRYPTION_KEY'
    ? randomBytes(32).toString('base64')
    : randomBytes(24).toString('base64url');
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

const command = process.argv[2];
if (command === undefined) {
  createEnv();
  writeS3Config();
} else if (command === 's3-config') {
  writeS3Config();
} else {
  fail(`Unknown command "${command}". Use no argument or "s3-config".`);
}

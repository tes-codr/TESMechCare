// Recreates the local test database from empty and applies the migrations (M2-7 fix 3).
// Usage: pnpm db:reset-test [machinecare_test]
//
// Local and test only. It refuses any database name other than machinecare_test, and any
// APP_ENV other than local, test or ci. It works only through the docker compose `postgres`
// service on this machine (the PostgreSQL superuser inside that container), with the same
// statements as docker/postgres/roles.sql, so it can never reach a server. Prints no values.
import { execFileSync } from 'node:child_process';

const TEST_DATABASE = 'machinecare_test';
const requested = process.argv[2] ?? TEST_DATABASE;
if (requested !== TEST_DATABASE) {
  console.error(`Refused: this command only recreates ${TEST_DATABASE}, not ${requested}.`);
  process.exit(1);
}
const appEnv = process.env.APP_ENV;
if (appEnv !== undefined && !['local', 'test', 'ci'].includes(appEnv)) {
  console.error(`Refused: APP_ENV is ${appEnv}; this command is for local and test only.`);
  process.exit(1);
}

// pnpm is a .cmd file on Windows, which needs the shell; every argument here is a constant.
const run = (command, args) =>
  execFileSync(command, args, {
    stdio: 'inherit',
    shell: command === 'pnpm' && process.platform === 'win32',
  });

console.log(`Recreating ${TEST_DATABASE} from empty…`);
run('docker', [
  'compose',
  'exec',
  '-T',
  'postgres',
  'psql',
  '-U',
  'postgres',
  '-v',
  'ON_ERROR_STOP=1',
  '-q',
  '-c',
  `DROP DATABASE IF EXISTS ${TEST_DATABASE} WITH (FORCE)`,
  '-c',
  `CREATE DATABASE ${TEST_DATABASE} OWNER mc_owner`,
  '-c',
  `REVOKE ALL ON DATABASE ${TEST_DATABASE} FROM PUBLIC`,
  '-c',
  `GRANT CONNECT ON DATABASE ${TEST_DATABASE} TO mc_app, mc_auth, mc_platform, mc_dispatch`,
]);
console.log('Applying the migrations…');
run('pnpm', ['--filter', '@machinecare/api', 'migrate:deploy:test']);
console.log(
  `${TEST_DATABASE} is empty with every migration applied. Seed it if a journey needs it.`,
);

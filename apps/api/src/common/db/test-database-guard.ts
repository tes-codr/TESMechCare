// Database tests may only touch a MachineCare test database (D-056). Every database test
// checks its connection strings with this guard before it opens a connection.

const TEST_DATABASE_NAME = /^machinecare_test(_[a-z0-9]+)*$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
/** Local Docker publishes PostgreSQL on 54320; CI services use the standard port. */
const LOCAL_PORT = '54320';
const CI_PORT = '5432';

export function assertTestDatabaseUrl(url: string, env: NodeJS.ProcessEnv = process.env): void {
  const { parsed, database } = parse(url);
  if (!TEST_DATABASE_NAME.test(database)) {
    throw new Error(
      `Refusing to run database tests against database "${database}": the name must start with machinecare_test`,
    );
  }
  assertLocal(parsed, env);
}

/** Prisma resets its shadow database, so tests may only point it at the local shadow database. */
export function assertShadowDatabaseUrl(url: string, env: NodeJS.ProcessEnv = process.env): void {
  const { parsed, database } = parse(url);
  if (database !== 'machinecare_shadow') {
    throw new Error(
      `Refusing to use "${database}" as a shadow database: only machinecare_shadow is allowed`,
    );
  }
  assertLocal(parsed, env);
}

/**
 * The local seed (M1-5 e) and a locally run API (M1-6) may only use the local development
 * database or a test database, on a local host and port; never the shadow database.
 */
export function assertLocalDatabaseUrl(
  url: string,
  action: string,
  env: NodeJS.ProcessEnv = process.env,
): void {
  const { parsed, database } = parse(url);
  if (database !== 'machinecare' && !TEST_DATABASE_NAME.test(database)) {
    throw new Error(
      `Refusing to ${action} database "${database}": only machinecare and machinecare_test databases are allowed`,
    );
  }
  assertLocal(parsed, env, action);
}

export function assertSeedDatabaseUrl(url: string, env: NodeJS.ProcessEnv = process.env): void {
  assertLocalDatabaseUrl(url, 'seed', env);
}

function parse(url: string): { parsed: URL; database: string } {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error('Refusing to run database tests: the connection string is not a valid URL');
  }
  if (parsed.protocol !== 'postgresql:' && parsed.protocol !== 'postgres:') {
    throw new Error('Refusing to run database tests: not a PostgreSQL connection string');
  }
  return { parsed, database: decodeURIComponent(parsed.pathname.replace(/^\//, '')) };
}

function assertLocal(parsed: URL, env: NodeJS.ProcessEnv, action = 'run database tests'): void {
  if (!LOCAL_HOSTS.has(parsed.hostname)) {
    throw new Error(
      `Refusing to ${action} against host "${parsed.hostname}": only local hosts are allowed`,
    );
  }
  const port = parsed.port || '5432';
  const allowedPorts = env['CI'] === 'true' ? [LOCAL_PORT, CI_PORT] : [LOCAL_PORT];
  if (!allowedPorts.includes(port)) {
    throw new Error(
      `Refusing to ${action} on port ${port}: allowed ports are ${allowedPorts.join(', ')}`,
    );
  }
}

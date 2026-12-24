import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { type Server, createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  Body,
  Controller,
  Get,
  HttpCode,
  type INestApplication,
  type LoggerService,
  Post,
  Req,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Redis } from 'ioredis';
import { AppModule } from '../../../app.module.js';
import { Core, RequireModule } from '../../access/modules.js';
import { RequirePermission, type RequestAccess } from '../../access/require-permission.js';
import { type AppEnv, loadAppConfig } from '../../config/app-config.js';
import { createDbClient, type DbClient } from '../../db/prisma.js';
import { testDatabaseUrl, testPools } from '../../db/testing/test-databases.js';
import { configureApp } from '../../http/configure-app.js';
import type { SignInLimits } from '../sign-in-limiter.js';
import { hashPassword } from '../passwords.js';
import { PasswordVerifier } from '../password-verifier.js';
import { ConcurrencyGate } from '../concurrency-gate.js';
import { AuthEmailKeyring, payloadAad } from '../../auth-email/keyring.js';
import { ObjectStorage, storageConfigFromEnv } from '../../storage/object-storage.js';
import { FileHost } from '../../storage/testing/file-host.js';

// Test harness for M1-6: the real Nest app with the production pipeline (configureApp), on the
// test database and local Redis, plus a stand-in breached-password service. Tests act like
// browsers: each keeps its cookies and comes from its own address (X-Forwarded-For, trusted
// only from the loopback proxy), so per-IP limits never leak between tests.

export const ORIGIN = 'http://localhost:5173';
export const REDIS_URL = 'redis://127.0.0.1:63790';
/** Database tests keep their files apart from the development bucket. */
export const TEST_BUCKET = 'machinecare-test';

export type Pools = ReturnType<typeof testPools>;

/** A tenant-only probe: proves the tenant comes from the session and permissions are checked. */
@Controller('probe')
@Core()
class ProbeController {
  @Get('tenant')
  tenant(@Req() request: { access?: RequestAccess }) {
    return request.access;
  }

  @Post('settings')
  @HttpCode(200)
  @RequirePermission('tenant.settings.edit')
  editSettings(@Req() request: { access?: RequestAccess }, @Body() body: unknown) {
    return { access: request.access, ignoredBody: body };
  }
}

/** AC-011: an endpoint behind a module; MODULE_NOT_ENTITLED unless SERVICE and REGISTRY are on. */
@Controller('probe')
class ModuleProbeController {
  @Get('service')
  @RequireModule('SERVICE')
  service() {
    return { ok: true };
  }
}

/** Stand-in for the Pwned Passwords range API. */
export class BreachStub {
  mode: 'normal' | 'down' | 'slow' = 'normal';
  breached = new Set<string>();
  onRequest: () => Promise<void> = async () => undefined;
  private server: Server | undefined;
  url = '';

  async start(): Promise<void> {
    this.server = createServer((request, response) => {
      void (async () => {
        await this.onRequest();
        if (this.mode === 'slow') return; // never answers
        if (this.mode === 'down') {
          response.writeHead(503).end();
          return;
        }
        const prefix = (request.url ?? '').split('/').pop() ?? '';
        const lines = [...this.breached]
          .map((p) => createHash('sha1').update(p).digest('hex').toUpperCase())
          .filter((h) => h.startsWith(prefix))
          .map((h) => `${h.slice(5)}:3`);
        response
          .writeHead(200, { 'content-type': 'text/plain' })
          .end([...lines, '0000000000000000000000000000000000A:0'].join('\r\n'));
      })();
    });
    await new Promise<void>((resolve) => this.server?.listen(0, '127.0.0.1', resolve));
    this.url = `http://127.0.0.1:${(this.server?.address() as AddressInfo).port}/range/`;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((resolve) => this.server?.close(() => resolve()));
  }
}

/**
 * Nest's Logger is process-wide: the last app's useLogger() receives every log line. So all
 * apps in a test file share this one collector, and a test that checks logs sees everything.
 */
class CollectingLogger implements LoggerService {
  lines: string[] = [];
  private add = (...parts: unknown[]) =>
    this.lines.push(parts.map((p) => JSON.stringify(p) ?? String(p)).join(' '));
  log = this.add;
  error = this.add;
  warn = this.add;
  debug = this.add;
  verbose = this.add;
}
const allLogs = new CollectingLogger();

export interface AuthApp {
  base: string;
  app: INestApplication;
  /** Decrypts queued sign-in emails, so a test can read a link as its recipient would. */
  keyring: AuthEmailKeyring;
  /** Outbox IDs handed to the queue after commit. */
  enqueued: string[];
  verifier: PasswordVerifier;
  breach: BreachStub;
  logs: CollectingLogger;
  /** Storage with links signed for `fileHost` (the reverse proxy's stand-in). */
  storage: ObjectStorage;
  fileHost: FileHost;
  close(): Promise<void>;
}

export async function startAuthApp(
  options: {
    appEnv?: AppEnv;
    allowAdminWithoutMfa?: boolean;
    trustedProxies?: string[];
    redisUrl?: string | null;
  } = {},
): Promise<AuthApp> {
  const clients: DbClient[] = [];
  const client = (role: 'app' | 'auth' | 'platform') => {
    const c = createDbClient({ connectionString: testDatabaseUrl(role), maxConnections: 4 });
    clients.push(c);
    return c;
  };
  const redisUrl = options.redisUrl === undefined ? REDIS_URL : options.redisUrl;
  const redis = redisUrl
    ? new Redis(redisUrl, { enableOfflineQueue: false, maxRetriesPerRequest: 1 })
    : null;
  redis?.on('error', () => undefined);
  const breach = new BreachStub();
  await breach.start();
  // Storage: SeaweedFS on its internal address, signed links for a separate file host (M2-5).
  const storageEnv = storageConfigFromEnv();
  const fileHost = new FileHost(new URL(storageEnv.endpoint), TEST_BUCKET, ORIGIN);
  await fileHost.start();
  const storage = new ObjectStorage({
    ...storageEnv,
    bucket: TEST_BUCKET,
    publicEndpoint: fileHost.url,
    linkSeconds: 60,
  });
  await storage.ensureBucket();
  const verifier = new PasswordVerifier(new ConcurrencyGate(4, 100));
  const keyring = AuthEmailKeyring.parse(`k1:${randomBytes(32).toString('base64')}`);
  const enqueued: string[] = [];
  const config = loadAppConfig({
    APP_ENV: options.appEnv ?? 'test',
    APP_URL: ORIGIN,
    TRUSTED_PROXIES:
      (options.trustedProxies ?? ['127.0.0.1', '::1', '::ffff:127.0.0.1']).join(',') || 'none',
    ...(options.allowAdminWithoutMfa !== undefined && {
      ALLOW_ADMIN_WITHOUT_MFA: String(options.allowAdminWithoutMfa),
    }),
  });
  const moduleRef = await Test.createTestingModule({
    imports: [
      AppModule.register({
        app: client('app'),
        auth: client('auth'),
        platform: client('platform'),
        storage,
        config,
        redis,
        pwnedPasswordsUrl: breach.url,
        breachTimeoutMs: 300,
        verifier,
        limiterPrefix: `mc-test-${randomUUID()}`,
        keyring,
        enqueueAuthEmail: async (id) => {
          enqueued.push(id);
        },
      }),
    ],
    controllers: [ProbeController, ModuleProbeController],
  }).compile();
  const logs = allLogs;
  const app = configureApp(moduleRef.createNestApplication({ logger: logs }), config);
  app.useLogger(logs);
  await app.listen(0, '127.0.0.1');
  return {
    base: `${await app.getUrl()}/api/v1`.replace('[::1]', '127.0.0.1'),
    app,
    keyring,
    enqueued,
    verifier,
    breach,
    logs,
    storage,
    fileHost,
    async close() {
      await app.close();
      await breach.stop();
      await fileHost.stop();
      redis?.disconnect();
      await Promise.all(clients.map((c) => c.$disconnect()));
    },
  };
}

const randomIp = () => `10.${[1, 2, 3].map(() => Math.floor(Math.random() * 254) + 1).join('.')}`;

export interface CallResult {
  status: number;
  body: Record<string, unknown> & { code?: string };
  setCookies: string[];
}

/** A browser: keeps its cookies, sends Origin on every request unless told not to. */
export class Browser {
  readonly cookies = new Map<string, string>();

  constructor(
    private readonly base: string,
    readonly ip = randomIp(),
  ) {}

  async call(
    method: string,
    path: string,
    body?: unknown,
    options: { origin?: string | null; headers?: Record<string, string> } = {},
  ): Promise<CallResult> {
    const headers: Record<string, string> = {
      'x-forwarded-for': this.ip,
      ...(body !== undefined && { 'content-type': 'application/json' }),
      ...(this.cookies.size > 0 && {
        cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
      }),
      ...options.headers,
    };
    const origin = options.origin === undefined ? ORIGIN : options.origin;
    if (origin !== null) headers['origin'] = origin;
    const response = await fetch(`${this.base}${path}`, {
      method,
      headers,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const setCookies = response.headers.getSetCookie();
    for (const cookie of setCookies) {
      const [pair = ''] = cookie.split(';');
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (/Max-Age=0\b/.test(cookie) || value === '') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    const text = await response.text();
    return {
      status: response.status,
      body: text ? (JSON.parse(text) as CallResult['body']) : {},
      setCookies,
    };
  }

  signIn(email: string, password: string) {
    return this.call('POST', '/auth/sign-in', { email, password });
  }

  get sessionToken(): string | undefined {
    return this.cookies.get('__Host-mc_session');
  }
}

// --- fixtures, written through the same roles the app uses ---------------------------------

export const newPassword = () => `pw-${randomBytes(12).toString('base64url')}`;

export async function newTenant(
  pools: Pools,
  name = `Tenant ${randomUUID().slice(0, 8)}`,
): Promise<string> {
  const id = randomUUID();
  await pools.platform.query('INSERT INTO app.tenants (id, name) VALUES ($1, $2)', [id, name]);
  return id;
}

export interface TestUser {
  id: string;
  email: string;
  password: string;
}

export async function newUser(
  pools: Pools,
  options: { password?: string | null; status?: 'active' | 'deactivated' } = {},
): Promise<TestUser> {
  const id = randomUUID();
  const email = `user-${id}@example.test`;
  const password = options.password === undefined ? newPassword() : (options.password ?? '');
  await pools.auth.query(
    `INSERT INTO app.users (id, email, name, status) VALUES ($1, $2, $3, $4)`,
    [id, email, 'Test User', options.status ?? 'active'],
  );
  if (options.password !== null) {
    await pools.auth.query(
      `INSERT INTO app.user_identities (user_id, kind, password_hash, verified_at)
       VALUES ($1, 'password', $2, now())`,
      [id, await hashPassword(password)],
    );
  }
  return { id, email, password };
}

/** An active staff membership with roles, linked through accept_invitation like a real one. */
export async function addMember(
  pools: Pools,
  tenantId: string,
  user: TestUser,
  roles: string[],
): Promise<string> {
  const membershipId = randomUUID();
  const tokenHash = createHash('sha256').update(randomBytes(32)).digest();
  const client = await pools.app.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    await client.query(
      `INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, kind)
       VALUES ($1, $2, 'Member', $3, 'staff')`,
      [membershipId, tenantId, user.email],
    );
    for (const role of roles) {
      await client.query(
        `INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role)
         VALUES ($1, $2, 'staff', $3)`,
        [tenantId, membershipId, role],
      );
    }
    await client.query(
      `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
      [tenantId, membershipId, user.email, tokenHash],
    );
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  const accepted = await pools.auth.query('SELECT * FROM app.accept_invitation($1, $2)', [
    tokenHash,
    user.id,
  ]);
  if (accepted.rowCount !== 1) throw new Error('membership was not accepted');
  return membershipId;
}

export async function inTenant<T>(
  pools: Pools,
  tenantId: string,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  const client = await pools.app.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const { rows } = await client.query(sql, params);
    await client.query('COMMIT');
    return rows as T[];
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function makeTesAdmin(pools: Pools, userId: string): Promise<void> {
  await pools.owner.query('INSERT INTO app.platform_admins (user_id) VALUES ($1)', [userId]);
}

/** Sets the platform sign-in limits; returns a function that restores the settings found. */
export async function useSignInLimits(
  pools: Pools,
  limits: SignInLimits,
): Promise<() => Promise<void>> {
  const { rows } = await pools.platform.query<{ settings: Record<string, unknown> }>(
    'SELECT settings FROM app.platform_settings WHERE id = 1',
  );
  const before = rows[0]?.settings ?? {};
  await pools.platform.query(
    'UPDATE app.platform_settings SET settings = $1, version = version + 1 WHERE id = 1',
    [{ ...before, signInLimits: limits }],
  );
  return async () => {
    await pools.platform.query(
      'UPDATE app.platform_settings SET settings = $1, version = version + 1 WHERE id = 1',
      [before],
    );
  };
}

/** Audit rows written since `since`, with no tenant (sign-in events), as text. */
export async function auditTextSince(pools: Pools, since: Date): Promise<string[]> {
  const { rows } = await pools.platform.query<{ text: string }>(
    `SELECT row_to_json(a)::text AS text FROM app.audit_log a
     WHERE a.tenant_id IS NULL AND a.at >= $1`,
    [since],
  );
  return rows.map((r) => r.text);
}

export async function auditActions(pools: Pools, userId: string, since: Date): Promise<string[]> {
  const { rows } = await pools.platform.query<{ action: string }>(
    `SELECT action FROM app.audit_log WHERE actor_user_id = $1 AND at >= $2 ORDER BY at, action`,
    [userId, since],
  );
  return rows.map((r) => r.action);
}

/**
 * The token in the newest queued email of this kind to this address, read the way its
 * recipient would read the link (decrypting the outbox payload as the worker does).
 */
export async function latestEmailToken(
  pools: Pools,
  keyring: AuthEmailKeyring,
  toEmail: string,
  kind: 'invitation' | 'password_reset',
): Promise<string | undefined> {
  const { rows } = await pools.auth.query<{
    id: string;
    payload_enc: Buffer | null;
    payload_key_id: string | null;
  }>(
    `SELECT id, payload_enc, payload_key_id FROM app.auth_email_outbox
     WHERE to_email = $1 AND kind = $2 ORDER BY created_at DESC, id DESC LIMIT 1`,
    [toEmail, kind],
  );
  const row = rows[0];
  if (!row?.payload_enc || !row.payload_key_id) return undefined;
  const plain = keyring.decrypt(
    row.payload_key_id,
    row.payload_enc,
    payloadAad({ id: row.id, kind, toEmail }),
  );
  return (JSON.parse(plain.toString('utf8')) as { token?: string }).token;
}

/** Queued emails of this kind to this address. */
export async function emailCount(pools: Pools, toEmail: string, kind: string): Promise<number> {
  const { rows } = await pools.auth.query<{ n: number }>(
    'SELECT count(*)::int AS n FROM app.auth_email_outbox WHERE to_email = $1 AND kind = $2',
    [toEmail, kind],
  );
  return rows[0]?.n ?? 0;
}

/** Sets platform settings (merged into what is stored); returns a function that restores them. */
export async function usePlatformSettings(
  pools: Pools,
  patch: Record<string, unknown>,
): Promise<() => Promise<void>> {
  const { rows } = await pools.platform.query<{ settings: Record<string, unknown> }>(
    'SELECT settings FROM app.platform_settings WHERE id = 1',
  );
  const before = rows[0]?.settings ?? {};
  await pools.platform.query(
    'UPDATE app.platform_settings SET settings = $1, version = version + 1 WHERE id = 1',
    [{ ...before, ...patch }],
  );
  return async () => {
    await pools.platform.query(
      'UPDATE app.platform_settings SET settings = $1, version = version + 1 WHERE id = 1',
      [before],
    );
  };
}

/** An invited membership with roles and no invitation yet, as an admin registers a person. */
export async function addInvitedMember(
  pools: Pools,
  tenantId: string,
  email: string,
  roles: string[],
  options: { kind?: 'staff' | 'distributor'; distributorId?: string } = {},
): Promise<string> {
  const kind = options.kind ?? 'staff';
  const membershipId = randomUUID();
  await inTenant(
    pools,
    tenantId,
    `INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, contact_phone, kind, distributor_id)
     VALUES ($1, $2, 'Invitee', $3, '+919876543210', $4, $5)`,
    [membershipId, tenantId, email, kind, options.distributorId ?? null],
  );
  for (const role of roles) {
    await inTenant(
      pools,
      tenantId,
      `INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role) VALUES ($1, $2, $3, $4)`,
      [tenantId, membershipId, kind, role],
    );
  }
  return membershipId;
}

export async function newDistributor(pools: Pools, tenantId: string): Promise<string> {
  const id = randomUUID();
  await inTenant(
    pools,
    tenantId,
    `INSERT INTO app.distributors (id, tenant_id, name) VALUES ($1, $2, 'Distributor')`,
    [id, tenantId],
  );
  return id;
}

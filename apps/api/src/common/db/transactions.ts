import type { DbClient, Tx } from './prisma.js';

// Every unit of database work runs in one transaction with transaction-local settings
// (OD-18, D-043). The setting ends with the transaction, so a pooled connection never
// carries a tenant or user over to the next request. Never hold these transactions open
// across email, PDF, upload or other network calls.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function assertUuid(value: string, name: string): void {
  if (!UUID.test(value)) throw new Error(`${name} must be a UUID`);
}

/** Tenant work on the mc_app client. tenantId always comes from the session, never from input. */
export async function withTenant<T>(
  app: DbClient,
  tenantId: string,
  fn: (tx: Tx) => Promise<T>,
  /** Longer than Prisma's 5-second default, only for long batch work such as an import (M2-12). */
  options?: { timeoutMs: number },
): Promise<T> {
  assertUuid(tenantId, 'tenantId');
  return app.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, true)`;
      return fn(tx);
    },
    options && { timeout: options.timeoutMs, maxWait: 10_000 },
  );
}

/**
 * TES admin work on the mc_platform client. app.user_id is the signed-in TES admin from the
 * session, set for this transaction only (platform_invite_first_admin and
 * platform_read_tenant_audit check it); never from request input.
 */
export async function withPlatformAdmin<T>(
  platform: DbClient,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  assertUuid(userId, 'userId');
  return platform.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${userId}, true)`;
    return fn(tx);
  });
}

/** Sign-in and tenant switching on the mc_auth client: sees only the user's own memberships. */
export async function withSignIn<T>(
  auth: DbClient,
  userId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  assertUuid(userId, 'userId');
  return auth.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.user_id', ${userId}, true)`;
    return fn(tx);
  });
}

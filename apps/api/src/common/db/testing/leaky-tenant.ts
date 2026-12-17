import type { DbClient, Tx } from '../prisma.js';

// Test-only control for the M1-4 isolation test: the mistake withTenant() must never make.
// set_config(..., false) sets the tenant for the whole session, so it stays on the pooled
// connection after the transaction ends and the next request on that connection inherits it.
// Never use this outside tests; it exists only to prove the isolation checks detect a leak.

export async function withLeakyTenant<T>(
  app: DbClient,
  tenantId: string,
  fn: (tx: Tx) => Promise<T>,
): Promise<T> {
  return app.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('app.tenant_id', ${tenantId}, false)`;
    return fn(tx);
  });
}

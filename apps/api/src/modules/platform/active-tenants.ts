import type { DbClient } from '../../common/db/prisma.js';

// Active tenant IDs for jobs that run for every tenant (M2-7 ownership job). Read on mc_platform,
// which sees every tenant (architecture 3.12); the job then works inside each tenant on mc_app.

export async function activeTenantIds(platform: DbClient): Promise<string[]> {
  const rows = await platform.$queryRaw<{ id: string }[]>`
    SELECT id::text AS id FROM app.tenants WHERE status = 'active' ORDER BY id`;
  return rows.map((r) => r.id);
}

import type { Tx } from '../../common/db/prisma.js';
import { AppError } from '../../common/errors/app-error.js';

// Customer facts other modules need inside their own transaction (M2-6, M2-7), without a
// request: the worker's ownership job uses them too, so they take only the transaction. The
// caller's scope is checked by CustomersService.customerInScope where a person asks.

/** The site's customer and status; NOT_FOUND if there is no such site. */
export async function siteOf(
  tx: Tx,
  siteId: string,
): Promise<{ customerId: string; status: string }> {
  const rows = await tx.$queryRaw<{ customer_id: string; status: string }[]>`
    SELECT customer_id::text AS customer_id, status FROM app.customer_sites WHERE id = ${siteId}::uuid`;
  const row = rows[0];
  if (!row) throw new AppError('NOT_FOUND', 'Site not found');
  return { customerId: row.customer_id, status: row.status };
}

/** The customer's status, or undefined if there is no such customer. */
export async function customerStatus(tx: Tx, customerId: string): Promise<string | undefined> {
  const rows = await tx.$queryRaw<{ status: string }[]>`
    SELECT status FROM app.customers WHERE id = ${customerId}::uuid`;
  return rows[0]?.status;
}

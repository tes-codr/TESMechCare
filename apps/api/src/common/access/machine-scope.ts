import type { Tx } from '../db/prisma.js';
import { hasPermission } from './permissions.js';
import type { CallerScope } from './scope.js';

// The machine scope (architecture 4.2, AC-016, M2-6), one rule for every module that shows
// machines or what hangs off them (documents now; readings, QR and service work later):
//  - machines.browse, staff: every machine of the tenant;
//  - machines.browse, distributor user: machines with an active link to their distributor;
//  - otherwise (engineers, distributor engineers): machines on their assigned work. Work orders
//    arrive in M3, so until then nothing.
// Anything outside is 404. Whether the caller may change a machine is a separate rule (machines
// service).

export interface MachineReach {
  /** Every machine of the tenant. */
  all: boolean;
  /** Machines with an active link to this distributor; null when `all` or nothing. */
  distributorId: string | null;
}

export function machineReach(scope: CallerScope): MachineReach {
  if (!hasPermission(scope.roles, 'machines.browse')) return { all: false, distributorId: null };
  if (scope.kind === 'distributor') return { all: false, distributorId: scope.distributorId };
  return { all: scope.kind === 'staff', distributorId: null };
}

/** Whether the machine is in the caller's machine scope (the same rule as the machine list). */
export async function machineInScope(tx: Tx, scope: CallerScope, machineId: string) {
  const reach = machineReach(scope);
  const rows = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT true AS ok FROM app.machines m
    WHERE m.id = ${machineId}::uuid
      AND (${reach.all}::boolean
           OR EXISTS (SELECT 1 FROM app.machine_distributor_links l
                      WHERE l.tenant_id = m.tenant_id AND l.machine_id = m.id AND l.valid_to IS NULL
                        AND l.distributor_id = ${reach.distributorId}::uuid))`;
  return rows[0]?.ok === true;
}

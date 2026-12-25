import type { DbClient, Tx } from '../db/prisma.js';
import { withSignIn, withTenant } from '../db/transactions.js';
import { type PlatformSettings, platformSettingsSchema } from '@machinecare/shared';

// What a user may do right now, read from the database on every request and at sign-in
// (rule 4, D-068 7): the user's status, whether they are a TES admin, and their active
// memberships with each tenant's status and the membership's roles. Nothing of this is kept
// in the session. Reads run as mc_auth with app.user_id set, so the sign-in policies show only
// this user's active memberships (D-048).

export interface MembershipAccess {
  membershipId: string;
  tenantId: string;
  tenantName: string;
  tenantActive: boolean;
  kind: 'staff' | 'distributor';
  displayName: string;
  roles: string[];
  /** False when the membership's distributor is inactive (M1-11 rule 8); true for staff. */
  distributorActive: boolean;
}

export interface UserAccess {
  userId: string;
  email: string;
  name: string;
  active: boolean;
  isTesAdmin: boolean;
  /** Active memberships only (row-level security); tenants may still be suspended. */
  memberships: MembershipAccess[];
  settings: PlatformSettings;
}

/** TES admins and tenant admins need MFA and get the admin session limits (architecture 8.1). */
export function needsAdminRules(access: UserAccess): boolean {
  return (
    access.isTesAdmin ||
    access.memberships.some((m) => m.tenantActive && m.roles.includes('tenant_admin'))
  );
}

export function sessionLimitsFor(access: UserAccess): {
  idleSeconds: number;
  absoluteSeconds: number;
} {
  const limits = access.settings.sessionLimits;
  return needsAdminRules(access) ? limits.admin : limits.standard;
}

/**
 * Memberships the user can work in now: active membership in an active tenant, and for a
 * distributor user, an active distributor.
 */
export const usableMemberships = (access: UserAccess): MembershipAccess[] =>
  access.memberships.filter((m) => m.tenantActive && m.distributorActive);

async function read(tx: Tx, userId: string): Promise<UserAccess | undefined> {
  const users = await tx.$queryRaw<{ email: string; name: string; status: string }[]>`
    SELECT email::text AS email, name, status FROM app.users WHERE id = ${userId}::uuid`;
  const user = users[0];
  if (!user) return undefined;
  const admins = await tx.$queryRaw<{ n: number }[]>`
    SELECT count(*)::int AS n FROM app.platform_admins WHERE user_id = ${userId}::uuid`;
  const memberships = await tx.$queryRaw<
    {
      id: string;
      tenant_id: string;
      tenant_name: string;
      tenant_status: string;
      kind: 'staff' | 'distributor';
      display_name: string;
      roles: string[];
    }[]
  >`
    SELECT m.id::text AS id, m.tenant_id::text AS tenant_id, t.name AS tenant_name,
           t.status AS tenant_status, m.kind, m.display_name,
           coalesce(array_agg(r.role ORDER BY r.role) FILTER (WHERE r.role IS NOT NULL), '{}') AS roles
    FROM app.memberships m
    JOIN app.tenants t ON t.id = m.tenant_id
    LEFT JOIN app.membership_roles r ON r.membership_id = m.id AND r.tenant_id = m.tenant_id
    -- Customer memberships sign in with the portal (M5); until then they are never offered.
    WHERE m.kind <> 'customer'
    GROUP BY m.id, m.tenant_id, t.name, t.status, m.kind, m.display_name
    ORDER BY t.name, m.kind`;
  const settingsRows = await tx.$queryRaw<{ settings: unknown }[]>`
    SELECT settings FROM app.platform_settings WHERE id = 1`;
  return {
    userId,
    email: user.email,
    name: user.name,
    active: user.status === 'active',
    isTesAdmin: (admins[0]?.n ?? 0) > 0,
    memberships: memberships.map((m) => ({
      membershipId: m.id,
      tenantId: m.tenant_id,
      tenantName: m.tenant_name,
      tenantActive: m.tenant_status === 'active',
      kind: m.kind,
      displayName: m.display_name,
      roles: m.roles,
      distributorActive: true,
    })),
    settings: platformSettingsSchema.parse(settingsRows[0]?.settings ?? {}),
  };
}

/**
 * The user's access. mc_auth cannot read distributors, so the status of each distributor
 * membership's distributor is read on mc_app, inside that membership's own tenant only.
 */
export async function loadUserAccess(
  auth: DbClient,
  app: DbClient,
  userId: string,
): Promise<UserAccess | undefined> {
  const access = await withSignIn(auth, userId, (tx) => read(tx, userId));
  for (const m of access?.memberships ?? []) {
    if (m.kind !== 'distributor') continue;
    const rows = await withTenant(
      app,
      m.tenantId,
      (tx) =>
        tx.$queryRaw<{ status: string }[]>`
        SELECT d.status FROM app.memberships m
        JOIN app.distributors d ON d.tenant_id = m.tenant_id AND d.id = m.distributor_id
        WHERE m.id = ${m.membershipId}::uuid`,
    );
    m.distributorActive = rows[0]?.status === 'active';
  }
  return access;
}

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { assertPasswordLength, hashPassword, verifyPassword } from '../../auth/passwords.js';
import { normaliseEmail } from '../../email.js';
import { insertMembership } from '../inserts.js';
import type { DbClient, Tx } from '../prisma.js';
import { withTenant } from '../transactions.js';

// Local seed data (M1-5 e): two tenants, a distributor in each, staff and distributor users,
// one user in both tenants, and a local TES admin (until the TES admin command, M1-9).
// It writes through the same roles and functions the application uses: mc_platform for
// tenants, mc_app for distributors, memberships, invitations and roles, mc_auth for users,
// and accept_invitation() to link each user. Only the TES admin row needs mc_owner, because
// no application role may add one (D-058). Running it again creates nothing new; a changed
// password in .env replaces the stored hash. Passwords come only from the caller (.env).

export interface SeedClients {
  owner: DbClient;
  app: DbClient;
  auth: DbClient;
  platform: DbClient;
}

export interface SeedPasswords {
  user: string;
  tesAdmin: string;
}

type Role =
  | 'tenant_admin'
  | 'management'
  | 'service_manager'
  | 'contract_manager'
  | 'engineer'
  | 'distributor_admin'
  | 'distributor_engineer';

interface SeedTenant {
  key: 'A' | 'B';
  id: string;
  name: string;
  modules: string[];
  distributor: { id: string; name: string };
}

interface SeedMembership {
  tenant: 'A' | 'B';
  kind: 'staff' | 'distributor';
  roles: Role[];
}

interface SeedUser {
  email: string;
  name: string;
  memberships: SeedMembership[];
}

const V1_MODULES = [
  'REGISTRY',
  'CUSTOMER',
  'INSTALLATION',
  'WARRANTY',
  'SERVICE',
  'MAINTENANCE',
  'AMC',
  'SPARES',
  'PORTAL',
  'ANALYTICS',
];

// Fixed IDs, so the seed finds its own rows again.
export const SEED_TENANTS: readonly SeedTenant[] = [
  {
    key: 'A',
    id: '5eed0000-0000-4000-8000-00000000000a',
    name: 'Acme Machines (seed)',
    modules: V1_MODULES,
    distributor: { id: '5eed0000-0000-4000-8000-0000000000d1', name: 'Acme North Distributors' },
  },
  {
    // Installation without Service (BRD 6.3), for entitlement tests.
    key: 'B',
    id: '5eed0000-0000-4000-8000-00000000000b',
    name: 'Bolt Industries (seed)',
    modules: ['REGISTRY', 'CUSTOMER', 'INSTALLATION'],
    distributor: { id: '5eed0000-0000-4000-8000-0000000000d2', name: 'Bolt Dealers' },
  },
];

const staff = (tenant: 'A' | 'B', ...roles: Role[]): SeedMembership => ({
  tenant,
  kind: 'staff',
  roles,
});
const distributor = (tenant: 'A' | 'B', ...roles: Role[]): SeedMembership => ({
  tenant,
  kind: 'distributor',
  roles,
});

export const SEED_USERS: readonly SeedUser[] = [
  { email: 'admin@acme.seed.test', name: 'Acme Admin', memberships: [staff('A', 'tenant_admin')] },
  {
    email: 'manager@acme.seed.test',
    name: 'Acme Manager',
    memberships: [staff('A', 'management')],
  },
  {
    email: 'service@acme.seed.test',
    name: 'Acme Service Manager',
    memberships: [staff('A', 'service_manager')],
  },
  {
    email: 'contracts@acme.seed.test',
    name: 'Acme Contract Manager',
    memberships: [staff('A', 'contract_manager')],
  },
  {
    email: 'engineer@acme.seed.test',
    name: 'Acme Engineer',
    memberships: [staff('A', 'engineer')],
  },
  {
    email: 'dist-admin@acme.seed.test',
    name: 'Acme North Admin',
    memberships: [distributor('A', 'distributor_admin')],
  },
  {
    email: 'dist-engineer@acme.seed.test',
    name: 'Acme North Engineer',
    memberships: [distributor('A', 'distributor_engineer')],
  },
  { email: 'admin@bolt.seed.test', name: 'Bolt Admin', memberships: [staff('B', 'tenant_admin')] },
  {
    email: 'dist-admin@bolt.seed.test',
    name: 'Bolt Dealers Admin',
    memberships: [distributor('B', 'distributor_admin')],
  },
  // In both tenants, for tenant switching (M1-6).
  {
    email: 'consultant@seed.test',
    name: 'Shared Consultant',
    memberships: [staff('A', 'engineer'), staff('B', 'service_manager')],
  },
];

export const SEED_TES_ADMIN = {
  email: 'tes-admin@machinecare.seed.test',
  name: 'TES Admin (seed)',
};

export interface SeedSummary {
  created: {
    tenants: number;
    users: number;
    memberships: number;
    roles: number;
    tesAdmins: number;
  };
  passwordsUpdated: number;
}

const sha256 = (data: Buffer): Buffer => createHash('sha256').update(data).digest();

export async function seedLocal(db: SeedClients, passwords: SeedPasswords): Promise<SeedSummary> {
  assertPasswordLength(passwords.user, 'SEED_USER_PASSWORD');
  assertPasswordLength(passwords.tesAdmin, 'SEED_TES_ADMIN_PASSWORD');
  const summary: SeedSummary = {
    created: { tenants: 0, users: 0, memberships: 0, roles: 0, tesAdmins: 0 },
    passwordsUpdated: 0,
  };

  for (const tenant of SEED_TENANTS) await seedTenant(db, tenant, summary);

  for (const user of SEED_USERS) {
    const userId = await seedUser(db.auth, user, passwords.user, summary);
    for (const membership of user.memberships) {
      const tenant = SEED_TENANTS.find((t) => t.key === membership.tenant);
      if (!tenant) throw new Error(`Unknown seed tenant ${membership.tenant}`);
      await seedMembership(db, tenant, user, userId, membership, summary);
    }
  }

  const tesAdminId = await seedUser(db.auth, SEED_TES_ADMIN, passwords.tesAdmin, summary);
  summary.created.tesAdmins += await db.owner.$executeRaw`
    INSERT INTO app.platform_admins (user_id) VALUES (${tesAdminId}::uuid)
    ON CONFLICT (user_id) DO NOTHING`;
  return summary;
}

async function seedTenant(
  db: SeedClients,
  tenant: SeedTenant,
  summary: SeedSummary,
): Promise<void> {
  await db.platform.$transaction(async (tx) => {
    summary.created.tenants += await tx.$executeRaw`
      INSERT INTO app.tenants (id, name) VALUES (${tenant.id}::uuid, ${tenant.name})
      ON CONFLICT (id) DO NOTHING`;
    await tx.$executeRaw`
      INSERT INTO app.tenant_settings (tenant_id) VALUES (${tenant.id}::uuid)
      ON CONFLICT (tenant_id) DO NOTHING`;
    await tx.$executeRaw`
      INSERT INTO app.tenant_file_controls (tenant_id) VALUES (${tenant.id}::uuid)
      ON CONFLICT (tenant_id) DO NOTHING`;
    for (const code of tenant.modules) {
      await tx.$executeRaw`
        INSERT INTO app.tenant_modules (id, tenant_id, module_code, state)
        VALUES (${randomUUID()}::uuid, ${tenant.id}::uuid, ${code}, 'active')
        ON CONFLICT (tenant_id, module_code) DO NOTHING`;
    }
  });
  await withTenant(db.app, tenant.id, async (tx) => {
    await tx.$executeRaw`
      INSERT INTO app.distributors (id, tenant_id, name)
      VALUES (${tenant.distributor.id}::uuid, ${tenant.id}::uuid, ${tenant.distributor.name})
      ON CONFLICT (id) DO NOTHING`;
    // M2-3 (D-057): the own-brand manufacturer and operating hours, as for a new tenant.
    await tx.$executeRaw`
      INSERT INTO app.manufacturers (tenant_id, name, is_own_brand)
      SELECT ${tenant.id}::uuid, ${tenant.name}, true
      WHERE NOT EXISTS (SELECT 1 FROM app.manufacturers WHERE is_own_brand)
      ON CONFLICT (tenant_id, name) DO NOTHING`;
    await tx.$executeRaw`
      INSERT INTO app.reading_parameters (tenant_id, code, name, unit, increasing)
      VALUES (${tenant.id}::uuid, 'operating_hours', 'Operating hours', 'h', true)
      ON CONFLICT (tenant_id, code, model_id) DO NOTHING`;
  });
}

/** Creates the user and their password identity, or brings the password up to date. */
async function seedUser(
  auth: DbClient,
  user: { email: string; name: string },
  password: string,
  summary: SeedSummary,
): Promise<string> {
  const email = normaliseEmail(user.email);
  return auth.$transaction(async (tx) => {
    const found = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM app.users WHERE email = ${email}::app.citext`;
    let userId = found[0]?.id;
    if (!userId) {
      userId = randomUUID();
      await tx.$executeRaw`
        INSERT INTO app.users (id, email, name) VALUES (${userId}::uuid, ${email}::app.citext, ${user.name})`;
      summary.created.users += 1;
    }
    const identity = await tx.$queryRaw<{ password_hash: string }[]>`
      SELECT password_hash FROM app.user_identities
      WHERE user_id = ${userId}::uuid AND kind = 'password'`;
    const stored = identity[0]?.password_hash;
    if (stored === undefined) {
      await tx.$executeRaw`
        INSERT INTO app.user_identities (id, user_id, kind, password_hash, verified_at)
        VALUES (${randomUUID()}::uuid, ${userId}::uuid, 'password', ${await hashPassword(password)}, now())`;
    } else if (!(await verifyPassword(stored, password))) {
      await tx.$executeRaw`
        UPDATE app.user_identities SET password_hash = ${await hashPassword(password)}
        WHERE user_id = ${userId}::uuid AND kind = 'password'`;
      summary.passwordsUpdated += 1;
    }
    return userId;
  });
}

async function seedMembership(
  db: SeedClients,
  tenant: SeedTenant,
  user: SeedUser,
  userId: string,
  membership: SeedMembership,
  summary: SeedSummary,
): Promise<void> {
  const email = normaliseEmail(user.email);
  const distributorId = membership.kind === 'distributor' ? tenant.distributor.id : undefined;

  // Find or create the membership, and an invitation when it has no user yet.
  const pending = await withTenant(db.app, tenant.id, async (tx: Tx) => {
    const found = await tx.$queryRaw<{ id: string; user_id: string | null }[]>`
      SELECT id::text AS id, user_id::text AS user_id FROM app.memberships
      WHERE contact_email = ${email}::app.citext AND kind = ${membership.kind}`;
    let membershipId = found[0]?.id;
    if (!membershipId) {
      membershipId = await insertMembership(tx, {
        tenantId: tenant.id,
        displayName: user.name,
        contactEmail: email,
        kind: membership.kind,
        ...(distributorId !== undefined && { distributorId }),
      });
      summary.created.memberships += 1;
    }
    for (const role of membership.roles) {
      summary.created.roles += await tx.$executeRaw`
        INSERT INTO app.membership_roles (id, tenant_id, membership_id, membership_kind, role)
        VALUES (${randomUUID()}::uuid, ${tenant.id}::uuid, ${membershipId}::uuid, ${membership.kind}, ${role})
        ON CONFLICT (tenant_id, membership_id, role) DO NOTHING`;
    }
    if (found[0]?.user_id) return null;
    const tokenHash = sha256(randomBytes(32));
    await tx.$executeRaw`
      INSERT INTO app.invitations (id, tenant_id, membership_id, email, token_hash, expires_at)
      VALUES (${randomUUID()}::uuid, ${tenant.id}::uuid, ${membershipId}::uuid, ${email}::app.citext,
              ${tokenHash}, now() + interval '1 hour')`;
    return tokenHash;
  });

  // Accepted through the same function as a real invitation (D-062, D-064).
  if (pending) {
    const accepted = await db.auth.$queryRaw<{ membership_id: string }[]>`
      SELECT membership_id::text AS membership_id FROM app.accept_invitation(${pending}, ${userId}::uuid)`;
    if (accepted.length !== 1) {
      throw new Error(`Seed invitation for ${email} in ${tenant.name} was not accepted`);
    }
  }
}

import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifyPassword } from '../../auth/passwords.js';
import { testPools } from '../testing/test-databases.js';
import {
  SEED_TENANTS,
  SEED_TES_ADMIN,
  SEED_USERS,
  type SeedSummary,
  seedLocal,
} from './local-seed.js';
import { createSeedClients, seedPasswords, seedUrls } from './seed-clients.js';

// M1-5 (e): local seed data. Runs twice without duplicates, takes passwords only from .env,
// and refuses any database other than the local machinecare or machinecare_test.

const clients = createSeedClients('machinecare_test');
const pools = testPools();
const passwords = seedPasswords();
let first: SeedSummary;
let second: SeedSummary;

beforeAll(async () => {
  first = await seedLocal(clients, passwords);
  second = await seedLocal(clients, passwords);
}, 120_000);

afterAll(async () => {
  await Promise.all(Object.values(clients).map((c) => c.$disconnect()));
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

const seedEmails = [...SEED_USERS.map((u) => u.email), SEED_TES_ADMIN.email];

async function membershipsOf(tenantId: string) {
  const client = await pools.app.connect();
  try {
    await client.query('BEGIN');
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [tenantId]);
    const { rows } = await client.query<{
      email: string;
      kind: string;
      status: string;
      linked: boolean;
      distributor_id: string | null;
      roles: string[];
    }>(
      `SELECT m.contact_email::text AS email, m.kind, m.status, m.user_id IS NOT NULL AS linked,
              m.distributor_id::text AS distributor_id,
              array_agg(r.role ORDER BY r.role) AS roles
       FROM app.memberships m JOIN app.membership_roles r ON r.membership_id = m.id
       WHERE m.contact_email = ANY($1::text[])
       GROUP BY m.id ORDER BY m.contact_email, m.kind`,
      [seedEmails],
    );
    await client.query('COMMIT');
    return rows;
  } finally {
    client.release();
  }
}

describe('local seed (M1-5 e)', () => {
  it('a second run creates nothing and changes no password', () => {
    expect(second).toEqual({
      created: { tenants: 0, users: 0, memberships: 0, roles: 0, tesAdmins: 0 },
      passwordsUpdated: 0,
    });
    // The first run either created everything or found an earlier seed: never a partial count.
    expect([0, 2]).toContain(first.created.tenants);
  });

  it('creates two tenants with their modules, settings, file controls and a distributor each', async () => {
    const { rows } = await pools.platform.query<{
      id: string;
      modules: string[];
      settings: boolean;
      files: boolean;
    }>(
      `SELECT t.id::text,
              (SELECT array_agg(module_code ORDER BY module_code) FROM app.tenant_modules m
                WHERE m.tenant_id = t.id AND m.state = 'active') AS modules,
              EXISTS (SELECT 1 FROM app.tenant_settings s WHERE s.tenant_id = t.id) AS settings,
              EXISTS (SELECT 1 FROM app.tenant_file_controls c WHERE c.tenant_id = t.id) AS files
       FROM app.tenants t WHERE t.id = ANY($1::uuid[]) ORDER BY t.id`,
      [SEED_TENANTS.map((t) => t.id)],
    );
    expect(rows).toEqual(
      SEED_TENANTS.map((t) => ({
        id: t.id,
        modules: [...t.modules].sort(),
        settings: true,
        files: true,
      })),
    );
  });

  it('gives every seeded user exactly the listed active memberships and roles, staff and distributor', async () => {
    for (const tenant of SEED_TENANTS) {
      const expected = SEED_USERS.flatMap((user) =>
        user.memberships
          .filter((m) => m.tenant === tenant.key)
          .map((m) => ({
            email: user.email,
            kind: m.kind,
            status: 'active',
            linked: true,
            distributor_id: m.kind === 'distributor' ? tenant.distributor.id : null,
            roles: [...m.roles].sort(),
          })),
      ).sort((a, b) => (a.email < b.email ? -1 : a.email > b.email ? 1 : 0));
      expect(await membershipsOf(tenant.id)).toEqual(expected);
    }
  });

  it('stores Argon2id hashes of the .env passwords, never the passwords themselves', async () => {
    const { rows } = await pools.auth.query<{ email: string; hash: string }>(
      `SELECT u.email::text AS email, i.password_hash AS hash
       FROM app.users u JOIN app.user_identities i ON i.user_id = u.id AND i.kind = 'password'
       WHERE u.email = ANY($1::text[])`,
      [seedEmails],
    );
    expect(rows.map((r) => r.email).sort()).toEqual([...seedEmails].sort());
    for (const row of rows) {
      const password = row.email === SEED_TES_ADMIN.email ? passwords.tesAdmin : passwords.user;
      // True/false only, so a failure never prints a password.
      expect(row.hash.startsWith('$argon2id$')).toBe(true);
      expect(row.hash.includes(password)).toBe(false);
      expect(await verifyPassword(row.hash, password)).toBe(true);
    }
  });

  it('adds the local TES admin, who has no tenant membership', async () => {
    const { rows } = await pools.auth.query<{ admin: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM app.platform_admins p JOIN app.users u ON u.id = p.user_id
                      WHERE u.email = $1) AS admin`,
      [SEED_TES_ADMIN.email],
    );
    expect(rows[0]?.admin).toBe(true);
    for (const tenant of SEED_TENANTS) {
      expect((await membershipsOf(tenant.id)).some((m) => m.email === SEED_TES_ADMIN.email)).toBe(
        false,
      );
    }
  });

  it('replaces the stored hashes when the .env password changes', async () => {
    const changed = { ...passwords, user: randomBytes(18).toString('base64url') };
    try {
      const summary = await seedLocal(clients, changed);
      expect(summary.passwordsUpdated).toBe(SEED_USERS.length);
      expect(summary.created).toEqual({
        tenants: 0,
        users: 0,
        memberships: 0,
        roles: 0,
        tesAdmins: 0,
      });
    } finally {
      expect((await seedLocal(clients, passwords)).passwordsUpdated).toBe(SEED_USERS.length);
    }
  });

  it('refuses a password shorter than 12 characters, naming the variable, before writing', async () => {
    await expect(seedLocal(clients, { ...passwords, user: 'too-short' })).rejects.toThrow(
      /^SEED_USER_PASSWORD must be 12 to 256 characters long$/,
    );
  });

  it('takes passwords only from the environment, naming a missing one without a value', () => {
    // Values made at run time, so no password value is written in this file.
    const sample = randomBytes(15).toString('base64url');
    const env = (...names: string[]) => Object.fromEntries(names.map((name) => [name, sample]));
    expect(() => seedPasswords(env('SEED_USER_PASSWORD'))).toThrow(
      /^Missing environment variable SEED_TES_ADMIN_PASSWORD$/,
    );
    expect(() =>
      seedPasswords({ ...env('SEED_TES_ADMIN_PASSWORD'), SEED_USER_PASSWORD: 'CHANGE_ME' }),
    ).toThrow(/^Missing environment variable SEED_USER_PASSWORD$/);
  });

  it.each(['machinecare_shadow', 'postgres', 'machinecare_prod', 'template1'])(
    'refuses to seed %s before connecting',
    (database) => {
      expect(() => seedUrls(database)).toThrow(`Refusing to seed database "${database}"`);
      expect(() => createSeedClients(database)).toThrow(/Refusing to seed/);
    },
  );
});

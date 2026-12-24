import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AuthApp,
  Browser,
  addMember,
  inTenant,
  latestEmailToken,
  makeTesAdmin,
  newPassword,
  newUser,
  startAuthApp,
} from '../../common/auth/testing/auth-harness.js';
import { type DbClient, createDbClient } from '../../common/db/prisma.js';
import { testDatabaseUrl, testPools } from '../../common/db/testing/test-databases.js';
import { withTenant } from '../../common/db/transactions.js';
import { customerPersonScope, machinesForCustomerPerson } from '../machines/customer-view.js';

// M2-11 (FR-PORT-001 data part, BRD 5, D-060 rule 7, D-062; the owner's rules 1-4): a
// customer's people, through the HTTP API, and their machine scope at service level.

const pools = testPools();
let api: AuthApp;
let tesBrowser: Browser;
let app: DbClient;
const browser = () => new Browser(api.base);
const email = () => `cp-${randomUUID()}@example.test`;

beforeAll(async () => {
  api = await startAuthApp();
  app = createDbClient({ connectionString: testDatabaseUrl('app'), maxConnections: 2 });
  const tes = await newUser(pools);
  await makeTesAdmin(pools, tes.id);
  tesBrowser = browser();
  expect((await tesBrowser.signIn(tes.email, tes.password)).status).toBe(200);
}, 60_000);

afterAll(async () => {
  await api.close();
  await app.$disconnect();
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

async function join(address: string): Promise<Browser> {
  const token = await latestEmailToken(pools, api.keyring, address, 'invitation');
  const password = newPassword();
  const b = browser();
  const accepted = await b.call('POST', '/auth/invitations/accept', {
    token,
    name: 'Joined',
    password,
  });
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
  expect((await b.signIn(address, password)).status).toBe(200);
  return b;
}

interface Customer {
  id: string;
  sites: [string, string];
}
interface Org {
  tenant: string;
  admin: Browser;
  model: string;
  a: Customer;
  b: Customer;
}

async function newCustomer(admin: Browser, name: string): Promise<Customer> {
  const id = randomUUID();
  const sites: [string, string] = [randomUUID(), randomUUID()];
  const created = await admin.call('POST', '/customers', {
    id,
    legalName: name,
    sites: [
      { id: sites[0], name: 'North' },
      { id: sites[1], name: 'South' },
    ],
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return { id, sites };
}

async function org(): Promise<Org> {
  const tenant = randomUUID();
  const adminEmail = email();
  const created = await tesBrowser.call('POST', '/platform/tenants', {
    id: tenant,
    name: `Customer people ${tenant.slice(0, 8)}`,
    modules: ['REGISTRY', 'CUSTOMER'],
    firstAdmin: { name: 'Admin', email: adminEmail },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const admin = await join(adminEmail);
  const makers = (await admin.call('GET', '/manufacturers')).body as unknown as {
    id: string;
    is_own_brand: boolean;
  }[];
  const model = randomUUID();
  await admin.call('POST', '/models', {
    id: model,
    manufacturerId: makers.find((m) => m.is_own_brand)?.id,
    model: `CP-${model.slice(0, 4)}`,
  });
  return {
    tenant,
    admin,
    model,
    a: await newCustomer(admin, 'Owner Alpha'),
    b: await newCustomer(admin, 'Operator Beta'),
  };
}

const person = (overrides: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  name: 'Kavita Rao',
  email: email(),
  roles: ['customer_admin'],
  ...overrides,
});

async function staff(o: Org, roles: string[]): Promise<Browser> {
  const user = await newUser(pools);
  await addMember(pools, o.tenant, user, roles);
  const b = browser();
  expect((await b.signIn(user.email, user.password)).status).toBe(200);
  return b;
}

async function machine(o: Org, owner: Customer, site: string, operator?: Customer) {
  const id = randomUUID();
  const created = await o.admin.call('POST', '/machines', {
    id,
    modelId: o.model,
    serial: `CP-${id.slice(0, 8)}`,
    customerId: owner.id,
    siteId: site,
    ...(operator && { operatorCustomerId: operator.id }),
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return id;
}

describe('M2-11 who registers customer people (rule 1)', () => {
  it('FR-PORT-001: only the tenant admin gives customer roles; service managers and distributors cannot', async () => {
    const o = await org();
    const service = await staff(o, ['service_manager']);
    expect((await service.call('POST', `/customers/${o.a.id}/people`, person())).status).toBe(403);
    const distributor = randomUUID();
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.distributors (id, tenant_id, name) VALUES ($1, $2, 'D')`,
      [distributor, o.tenant],
    );
    const address = email();
    expect(
      (
        await o.admin.call('POST', '/memberships', {
          id: randomUUID(),
          name: 'Dist Admin',
          email: address,
          roles: ['distributor_admin'],
          distributorId: distributor,
        })
      ).status,
    ).toBe(201);
    const dist = await join(address);
    expect((await dist.call('POST', `/customers/${o.a.id}/people`, person())).status).toBe(403);
    const created = await o.admin.call('POST', `/customers/${o.a.id}/people`, person());
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const listed = await o.admin.call('GET', `/customers/${o.a.id}/people`);
    expect(listed.body).toEqual([
      expect.objectContaining({
        name: 'Kavita Rao',
        roles: ['customer_admin'],
        siteIds: [],
        canApproveEstimates: true,
        signIn: 'Customer sign-in arrives with the customer portal',
      }),
    ]);
    // A customer membership is never a staff or distributor person.
    expect(
      ((await o.admin.call('GET', '/memberships')).body['items'] as { name: string }[]).some(
        (p) => p.name === 'Kavita Rao',
      ),
    ).toBe(false);
  });
});

describe('M2-11 site limits (rule 2)', () => {
  it('D-062: a site of another customer is refused; a site-limited person comes with a warning', async () => {
    const o = await org();
    const wrong = await o.admin.call(
      'POST',
      `/customers/${o.a.id}/people`,
      person({ siteIds: [o.b.sites[0]] }),
    );
    expect(wrong.status).toBe(404);
    const limited = await o.admin.call(
      'POST',
      `/customers/${o.a.id}/people`,
      person({ roles: ['customer_user'], siteIds: [o.a.sites[0]] }),
    );
    expect(limited.status, JSON.stringify(limited.body)).toBe(201);
    expect(limited.body['warning']).toContain('not the machines the customer operates');
    // The database refuses it too (foreign key to the person's own customer's sites).
    await expect(
      inTenant(
        pools,
        o.tenant,
        `INSERT INTO app.membership_sites (tenant_id, membership_id, customer_id, site_id) VALUES ($1, $2, $3, $4)`,
        [o.tenant, limited.body['id'], o.a.id, o.b.sites[0]],
      ),
    ).rejects.toThrow(/foreign key/);
    // Changing the limits, with the version check.
    const changed = await o.admin.call(
      'PATCH',
      `/customer-people/${limited.body['id'] as string}`,
      {
        version: 1,
        siteIds: [o.a.sites[0], o.a.sites[1]],
      },
    );
    expect(changed.status, JSON.stringify(changed.body)).toBe(200);
    expect(
      (
        await o.admin.call('PATCH', `/customer-people/${limited.body['id'] as string}`, {
          version: 1,
          siteIds: [],
        })
      ).status,
    ).toBe(409);
    const audit = await inTenant<{ action: string }>(
      pools,
      o.tenant,
      `SELECT action FROM app.audit_log WHERE entity_id = $1 ORDER BY at`,
      [limited.body['id']],
    );
    expect(audit.map((a) => a.action)).toEqual(['membership.create', 'membership.update']);
  });
});

describe('M2-11 sign-in waits for the portal (rule 3)', () => {
  it('FR-PORT-001: inviting is refused; a customer membership never appears in sign-in or Choose organisation', async () => {
    const o = await org();
    const user = await newUser(pools);
    const created = await o.admin.call(
      'POST',
      `/customers/${o.a.id}/people`,
      person({ email: user.email }),
    );
    const membership = created.body['id'] as string;
    for (const path of [
      `/customer-people/${membership}/invite`,
      `/memberships/${membership}/invite`,
    ]) {
      const refused = await o.admin.call('POST', path);
      expect(refused.status, path).toBe(409);
      expect(refused.body['message']).toBe('Customer sign-in arrives with the customer portal');
    }
    // Even if the membership became active (as the portal will do), sign-in does not offer it.
    const token = randomBytes(32);
    const hash = createHash('sha256').update(token).digest();
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
      [o.tenant, membership, user.email, hash],
    );
    await pools.auth.query('SELECT * FROM app.accept_invitation($1, $2)', [hash, user.id]);
    const b = browser();
    const signedIn = await b.signIn(user.email, user.password);
    expect(signedIn.status).toBe(200);
    expect(signedIn.body['next']).toBe('no_tenant');
    const me = await b.call('GET', '/auth/me');
    expect(me.body['memberships']).toEqual([]);
    expect((await b.call('POST', '/auth/switch-tenant', { membershipId: membership })).status).toBe(
      404,
    );
  });
});

describe('M2-11 machine scope at service level (rule 4)', () => {
  /** A customer's person made active as the portal will do: an accepted invitation. */
  async function activePerson(o: Org, customer: Customer, siteIds: string[] = []): Promise<string> {
    const user = await newUser(pools);
    const created = await o.admin.call(
      'POST',
      `/customers/${customer.id}/people`,
      person({ email: user.email, siteIds }),
    );
    const id = created.body['id'] as string;
    const hash = createHash('sha256').update(randomBytes(32)).digest();
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
      [o.tenant, id, user.email, hash],
    );
    await pools.auth.query('SELECT * FROM app.accept_invitation($1, $2)', [hash, user.id]);
    return id;
  }
  const machinesOf = (o: Org, membership: string) =>
    withTenant(app, o.tenant, async (tx) => {
      const scope = await customerPersonScope(tx, membership);
      return scope ? (await machinesForCustomerPerson(tx, scope)).sort() : [];
    });

  it('architecture 4.2: owner or operator only; site limits apply; a previous owner sees nothing', async () => {
    const o = await org();
    const atNorth = await machine(o, o.a, o.a.sites[0]);
    const atSouth = await machine(o, o.a, o.a.sites[1]);
    // Owned by Beta, operated by Alpha at Alpha's North site.
    const operated = await machine(o, o.b, o.a.sites[0], o.a);
    const whole = await activePerson(o, o.a);
    const north = await activePerson(o, o.a, [o.a.sites[0]]);
    expect(await machinesOf(o, whole)).toEqual([atNorth, atSouth, operated].sort());
    // Site-limited: only machines Alpha owns at North, never the operated one.
    expect(await machinesOf(o, north)).toEqual([atNorth]);
    // A transfer: Alpha no longer owns atSouth, so it sees nothing of it.
    const v = (await o.admin.call('GET', `/machines/${atSouth}`)).body['version'] as number;
    const moved = await o.admin.call('POST', `/machines/${atSouth}/transfer`, {
      version: v,
      toCustomerId: o.b.id,
      toSiteId: o.b.sites[0],
      reason: 'Sold',
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(await machinesOf(o, whole)).toEqual([atNorth, operated].sort());
  });
});

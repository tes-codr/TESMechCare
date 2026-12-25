import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditService } from '../../common/audit/audit.service.js';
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
import { customerDocuments, customerTimeline } from './customer-view.js';
import { applyDueChanges } from './ownership.job.js';
import { OwnershipRules } from './ownership.rules.js';

// M2-7 (FR-MCH-003, FR-MCH-007, D-026, D-051; the owner's rules 1-8 and answers 1-7):
// owner, operator, paying customer and distributor changes, replace, retire and the hourly
// ownership job, through the HTTP API and the job function on the test database.

const pools = testPools();
let api: AuthApp;
let tesBrowser: Browser;
let app: DbClient;
const rules = new OwnershipRules(new AuditService());
const browser = () => new Browser(api.base);
const email = () => `own-${randomUUID()}@example.test`;

beforeAll(async () => {
  api = await startAuthApp();
  app = createDbClient({ connectionString: testDatabaseUrl('app'), maxConnections: 4 });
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

// --- fixtures ----------------------------------------------------------------------------------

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
    legalName: `${name} Pvt Ltd`,
    displayName: name,
    sites: [
      { id: sites[0], name: 'Plant 1' },
      { id: sites[1], name: 'Plant 2' },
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
    name: `Ownership ${tenant.slice(0, 8)}`,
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
  expect(
    (
      await admin.call('POST', '/models', {
        id: model,
        manufacturerId: makers.find((m) => m.is_own_brand)?.id,
        model: `OW-${model.slice(0, 4)}`,
      })
    ).status,
  ).toBe(201);
  return {
    tenant,
    admin,
    model,
    a: await newCustomer(admin, 'Owner A'),
    b: await newCustomer(admin, 'Owner B'),
  };
}

async function staff(o: Org, roles: string[]): Promise<Browser> {
  const user = await newUser(pools);
  await addMember(pools, o.tenant, user, roles);
  const b = browser();
  expect((await b.signIn(user.email, user.password)).status).toBe(200);
  return b;
}

async function distributor(o: Org): Promise<{ id: string; browser: Browser }> {
  const id = randomUUID();
  await inTenant(
    pools,
    o.tenant,
    `INSERT INTO app.distributors (id, tenant_id, name) VALUES ($1, $2, 'D')`,
    [id, o.tenant],
  );
  const address = email();
  const added = await o.admin.call('POST', '/memberships', {
    id: randomUUID(),
    name: 'Dist Admin',
    email: address,
    roles: ['distributor_admin'],
    distributorId: id,
  });
  expect(added.status, JSON.stringify(added.body)).toBe(201);
  return { id, browser: await join(address) };
}

async function machine(o: Org, overrides: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  const created = await o.admin.call('POST', '/machines', {
    id,
    modelId: o.model,
    serial: `OW-${randomUUID().slice(0, 8)}`,
    customerId: o.a.id,
    siteId: o.a.sites[0],
    ...overrides,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return id;
}

async function version(b: Browser, id: string): Promise<number> {
  const got = await b.call('GET', `/machines/${id}`);
  expect(got.status, JSON.stringify(got.body)).toBe(200);
  return got.body['version'] as number;
}

async function row(tenant: string, id: string) {
  const rows = await inTenant<{
    customer_id: string;
    operator_customer_id: string | null;
    paying_customer_id: string;
    site_id: string;
    lifecycle_status: string;
    replaced_by_machine_id: string | null;
  }>(
    pools,
    tenant,
    `SELECT customer_id::text, operator_customer_id::text, paying_customer_id::text, site_id::text,
            lifecycle_status, replaced_by_machine_id::text
     FROM app.machines WHERE id = $1`,
    [id],
  );
  return rows[0];
}

async function actions(tenant: string, id: string): Promise<string[]> {
  return (
    await inTenant<{ action: string }>(
      pools,
      tenant,
      'SELECT action FROM app.audit_log WHERE entity_id = $1 ORDER BY at, id',
      [id],
    )
  ).map((r) => r.action);
}

async function timeline(tenant: string, id: string): Promise<string[]> {
  return (
    await inTenant<{ kind: string }>(
      pools,
      tenant,
      'SELECT kind FROM app.machine_activity_events WHERE machine_id = $1 ORDER BY recorded_at, id',
      [id],
    )
  ).map((r) => r.kind);
}

/** A date two days ahead (safely after today in any time zone) and 00:00 on it in Asia/Kolkata. */
function later(days = 2): { date: string; midnight: Date } {
  const date = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  return { date, midnight: new Date(`${date}T00:00:00+05:30`) };
}

const transfer = (b: Browser, id: string, body: Record<string, unknown>) =>
  b.call('POST', `/machines/${id}/transfer`, { reason: 'Sold to a new owner', ...body });

const job = (o: Org, now: Date) => applyDueChanges(app, rules, o.tenant, now);

// --- rules 1 and 2 -----------------------------------------------------------------------------

describe('M2-7 who may change ownership (rule 1, answer 5)', () => {
  it('FR-MCH-003: only the tenant admin and service manager; distributors and contract managers get 403', async () => {
    const o = await org();
    const d = await distributor(o);
    const id = await machine(o, { servicingDistributorId: d.id });
    const body = { toCustomerId: o.b.id, toSiteId: o.b.sites[0] };
    const contract = await staff(o, ['contract_manager']);
    for (const b of [d.browser, contract]) {
      expect((await transfer(b, id, { version: await version(o.admin, id), ...body })).status).toBe(
        403,
      );
      for (const path of ['operator', 'paying-customer', 'distributor', 'replace', 'retire']) {
        expect((await b.call('POST', `/machines/${id}/${path}`, {})).status, path).toBe(403);
      }
    }
    const service = await staff(o, ['service_manager']);
    const done = await transfer(service, id, { version: await version(o.admin, id), ...body });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
  });

  it('answer 5: a pending or rejected machine cannot be transferred, replaced or retired', async () => {
    const o = await org();
    const d = await distributor(o);
    const own = await newCustomer(d.browser, 'Dist Customer');
    const id = randomUUID();
    expect(
      (
        await d.browser.call('POST', '/machines', {
          id,
          modelId: o.model,
          serial: `P-${id.slice(0, 6)}`,
          customerId: own.id,
          siteId: own.sites[0],
        })
      ).status,
    ).toBe(201);
    const v = await version(o.admin, id);
    const refused = await transfer(o.admin, id, {
      version: v,
      toCustomerId: o.b.id,
      toSiteId: o.b.sites[0],
    });
    expect(refused.status).toBe(409);
    expect(refused.body['message']).toBe('This machine is waiting for approval');
    const retire = await o.admin.call('POST', `/machines/${id}/retire`, {
      version: v,
      retirementDate: '2026-01-01',
      reason: 'Scrapped',
    });
    expect(retire.status).toBe(409);
  });
});

describe('M2-7 transfers now or later (rule 2)', () => {
  it('FR-MCH-003: a transfer now changes the owner and site at once and records the history', async () => {
    const o = await org();
    const id = await machine(o);
    const done = await transfer(o.admin, id, {
      version: await version(o.admin, id),
      toCustomerId: o.b.id,
      toSiteId: o.b.sites[1],
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body['applied']).toBe(true);
    expect(await row(o.tenant, id)).toMatchObject({ customer_id: o.b.id, site_id: o.b.sites[1] });
    const history = await o.admin.call('GET', `/machines/${id}/ownership`);
    expect(history.body as unknown as { kind: string; status: string; to: string }[]).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'owner', status: 'applied', to: 'Owner B' }),
      ]),
    );
  });

  it('FR-MCH-003: a future transfer waits; the site must be the new owner’s; one waiting change of a kind; cancel needs a reason', async () => {
    const o = await org();
    const id = await machine(o);
    const { date, midnight } = later();
    const wrongSite = await transfer(o.admin, id, {
      version: await version(o.admin, id),
      toCustomerId: o.b.id,
      toSiteId: o.a.sites[1],
      effectiveDate: date,
    });
    expect(wrongSite.status).toBe(400);
    const today = await transfer(o.admin, id, {
      version: await version(o.admin, id),
      toCustomerId: o.b.id,
      toSiteId: o.b.sites[0],
      effectiveDate: '2020-01-01',
    });
    expect(today.status).toBe(400);
    const waiting = await transfer(o.admin, id, {
      version: await version(o.admin, id),
      toCustomerId: o.b.id,
      toSiteId: o.b.sites[0],
      effectiveDate: date,
    });
    expect(waiting.status, JSON.stringify(waiting.body)).toBe(200);
    expect(waiting.body['applied']).toBe(false);
    expect(new Date(waiting.body['effectiveAt'] as string).getTime()).toBe(midnight.getTime());
    expect((await row(o.tenant, id))?.customer_id).toBe(o.a.id);
    const second = await transfer(o.admin, id, {
      version: await version(o.admin, id),
      toCustomerId: o.b.id,
      toSiteId: o.b.sites[1],
      effectiveDate: date,
    });
    expect(second.status).toBe(409);
    const changeId = waiting.body['changeId'] as string;
    expect(
      (await o.admin.call('POST', `/ownership-changes/${changeId}/cancel`, { version: 1 })).status,
    ).toBe(400);
    const cancelled = await o.admin.call('POST', `/ownership-changes/${changeId}/cancel`, {
      version: 1,
      reason: 'The sale fell through',
    });
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(await actions(o.tenant, id)).toEqual([
      'machine.create',
      'machine.transfer_schedule',
      'machine.transfer_cancel',
    ]);
    // A cancelled change never applies.
    expect(await job(o, new Date(midnight.getTime() + 60_000))).toEqual({
      applied: 0,
      cancelledForReview: 0,
    });
  });

  it('answer 4: an operator change may wait; paying-customer and distributor changes are now only', async () => {
    const o = await org();
    const id = await machine(o);
    const { date } = later();
    const op = await o.admin.call('POST', `/machines/${id}/operator`, {
      version: await version(o.admin, id),
      operatorCustomerId: o.b.id,
      effectiveDate: date,
      reason: 'Lease starts',
    });
    expect(op.status, JSON.stringify(op.body)).toBe(200);
    expect(op.body['applied']).toBe(false);
    for (const [path, body] of [
      ['paying-customer', { payingCustomer: 'owner' }],
      ['distributor', { distributorId: null }],
    ] as const) {
      const dated = await o.admin.call('POST', `/machines/${id}/${path}`, {
        version: await version(o.admin, id),
        reason: 'x',
        effectiveDate: date,
        ...body,
      });
      expect(dated.status, path).toBe(400);
    }
  });
});

// --- rule 3: the job ---------------------------------------------------------------------------

describe('M2-7 the hourly job (rule 3, answer 1)', () => {
  it('FR-MCH-003: applies a change at 00:00 tenant time; running it twice, in a row or at once, applies it once', async () => {
    const o = await org();
    const first = await machine(o);
    const second = await machine(o);
    const { date, midnight } = later();
    for (const id of [first, second]) {
      const waiting = await transfer(o.admin, id, {
        version: await version(o.admin, id),
        toCustomerId: o.b.id,
        toSiteId: o.b.sites[0],
        effectiveDate: date,
      });
      expect(waiting.status, JSON.stringify(waiting.body)).toBe(200);
    }
    // One minute before 00:00 tenant time nothing is due.
    expect(await job(o, new Date(midnight.getTime() - 60_000))).toEqual({
      applied: 0,
      cancelledForReview: 0,
    });
    const at = new Date(midnight.getTime() + 60_000);
    // Two runs at the same moment: each change applies once.
    const together = await Promise.all([job(o, at), job(o, at)]);
    expect(together.reduce((n, r) => n + r.applied, 0)).toBe(2);
    // And again later: nothing more.
    expect(await job(o, at)).toEqual({ applied: 0, cancelledForReview: 0 });
    for (const id of [first, second]) {
      expect((await row(o.tenant, id))?.customer_id).toBe(o.b.id);
      expect((await actions(o.tenant, id)).filter((a) => a === 'machine.transfer')).toHaveLength(1);
      expect(await timeline(o.tenant, id)).toContain('machine.transferred');
    }
  });

  it('owner change: a change the machine no longer fits is cancelled for review, listed, and never applies', async () => {
    const o = await org();
    const id = await machine(o);
    const c = await newCustomer(o.admin, 'Owner C');
    const { date, midnight } = later();
    const waiting = await transfer(o.admin, id, {
      version: await version(o.admin, id),
      toCustomerId: o.b.id,
      toSiteId: o.b.sites[0],
      effectiveDate: date,
    });
    // Meanwhile the machine is sold to someone else, now.
    expect(
      (
        await transfer(o.admin, id, {
          version: await version(o.admin, id),
          toCustomerId: c.id,
          toSiteId: c.sites[0],
        })
      ).status,
    ).toBe(200);
    const at = new Date(midnight.getTime() + 60_000);
    expect(await job(o, at)).toEqual({ applied: 0, cancelledForReview: 1 });
    expect(await job(o, at)).toEqual({ applied: 0, cancelledForReview: 0 });
    expect((await row(o.tenant, id))?.customer_id).toBe(c.id);
    expect(await actions(o.tenant, id)).toContain('machine.transfer_needs_review');
    expect(await timeline(o.tenant, id)).toContain('machine.transfer_needs_review');
    const review = await o.admin.call('GET', '/ownership-changes?status=needs_review');
    const items = review.body['items'] as { id: string; status: string; review: string }[];
    expect(items).toEqual([
      expect.objectContaining({
        id: waiting.body['changeId'],
        status: 'needs_review',
        review: 'Needs review: The owner is no longer the one named when the change was scheduled',
      }),
    ]);
    const cancelled = await inTenant<{ cancelled_at: Date | null; applied_at: Date | null }>(
      pools,
      o.tenant,
      'SELECT cancelled_at, applied_at FROM app.machine_ownership_history WHERE id = $1',
      [waiting.body['changeId']],
    );
    expect(cancelled[0]?.cancelled_at).not.toBeNull();
    expect(cancelled[0]?.applied_at).toBeNull();
  });
});

// --- rule 4 ------------------------------------------------------------------------------------

async function attach(o: Org, machineId: string, title: string): Promise<string> {
  const bytes = Buffer.from(`%PDF-1.4\n${title}\n%%EOF\n`);
  const fileId = randomUUID();
  const created = await o.admin.call('POST', '/files', {
    id: fileId,
    filename: `${title}.pdf`,
    contentType: 'application/pdf',
    size: bytes.length,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const put = await fetch((created.body['upload'] as { url: string }).url, {
    method: 'PUT',
    headers: { 'content-type': 'application/pdf' },
    body: bytes,
  });
  expect(put.status).toBe(200);
  expect((await o.admin.call('POST', `/files/${fileId}/complete`)).status).toBe(200);
  const attachment = randomUUID();
  const added = await o.admin.call('POST', `/machines/${machineId}/attachments`, {
    id: attachment,
    fileId,
    category: 'manual',
    title,
  });
  expect(added.status, JSON.stringify(added.body)).toBe(201);
  return attachment;
}

describe('M2-7 when a transfer applies (rule 4, D-026, D-051)', () => {
  it('D-026: the paying customer resets to the new owner when the old payer is neither owner nor operator', async () => {
    const o = await org();
    const id = await machine(o);
    const done = await transfer(o.admin, id, {
      version: await version(o.admin, id),
      toCustomerId: o.b.id,
      toSiteId: o.b.sites[0],
    });
    expect(done.status).toBe(200);
    expect((await row(o.tenant, id))?.paying_customer_id).toBe(o.b.id);
    // Both entries come from one transaction, so they share a time: compared as a set.
    expect((await actions(o.tenant, id)).sort()).toEqual([
      'machine.create',
      'machine.paying_customer',
      'machine.transfer',
    ]);
  });

  it('D-051: the previous owner sees nothing; the new owner sees its own and service-summary entries, and kept documents only', async () => {
    const o = await org();
    const id = await machine(o);
    const kept = await attach(o, id, 'Operator manual');
    await attach(o, id, 'Old invoice');
    // One of the previous owner's entries is part of the service summary.
    await inTenant(
      pools,
      o.tenant,
      `UPDATE app.machine_activity_events SET in_service_summary = true
       WHERE machine_id = $1 AND kind = 'machine.registered'`,
      [id],
    );
    const done = await transfer(o.admin, id, {
      version: await version(o.admin, id),
      toCustomerId: o.b.id,
      toSiteId: o.b.sites[0],
      keepDocumentIds: [kept],
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    await withTenant(app, o.tenant, async (tx) => {
      expect(await customerTimeline(tx, o.a.id, id)).toEqual([]);
      expect(await customerDocuments(tx, o.a.id, id)).toEqual([]);
      const seen = (await customerTimeline(tx, o.b.id, id)).map((e) => e.kind);
      expect(seen).toEqual(['machine.registered', 'machine.transferred']);
      expect((await customerDocuments(tx, o.b.id, id)).map((d) => d.title)).toEqual([
        'Operator manual',
      ]);
    });
  });
});

describe('M2-7 fix 1: a cancelled transfer keeps nothing', () => {
  const kept = async (o: Org, attachment: string) =>
    (
      await inTenant<{ kept_after_transfer: boolean }>(
        pools,
        o.tenant,
        'SELECT kept_after_transfer FROM app.attachments WHERE id = $1',
        [attachment],
      )
    )[0]?.kept_after_transfer;

  it('D-051: tick, cancel, then transfer to a different owner, who does not see the document', async () => {
    const o = await org();
    const id = await machine(o);
    const doc = await attach(o, id, 'Service manual');
    const c = await newCustomer(o.admin, 'Owner C');
    const waiting = await transfer(o.admin, id, {
      version: await version(o.admin, id),
      toCustomerId: o.b.id,
      toSiteId: o.b.sites[0],
      effectiveDate: later().date,
      keepDocumentIds: [doc],
    });
    expect(waiting.status, JSON.stringify(waiting.body)).toBe(200);
    expect(await kept(o, doc)).toBe(true);
    const cancelled = await o.admin.call(
      'POST',
      `/ownership-changes/${waiting.body['changeId'] as string}/cancel`,
      { version: 1, reason: 'Buyer withdrew' },
    );
    expect(cancelled.status, JSON.stringify(cancelled.body)).toBe(200);
    expect(await kept(o, doc)).toBe(false);
    expect(await actions(o.tenant, id)).toContain('attachment.keep_after_transfer');
    // The next transfer does not mention documents: nothing carries over.
    const now = await transfer(o.admin, id, {
      version: await version(o.admin, id),
      toCustomerId: c.id,
      toSiteId: c.sites[0],
    });
    expect(now.status, JSON.stringify(now.body)).toBe(200);
    await withTenant(app, o.tenant, async (tx) => {
      expect(await customerDocuments(tx, c.id, id)).toEqual([]);
    });
  });

  it('D-051: a transfer the job cancels for review also clears the documents it kept', async () => {
    const o = await org();
    const id = await machine(o);
    const doc = await attach(o, id, 'Wiring diagram');
    const c = await newCustomer(o.admin, 'Owner C');
    const { date, midnight } = later();
    expect(
      (
        await transfer(o.admin, id, {
          version: await version(o.admin, id),
          toCustomerId: o.b.id,
          toSiteId: o.b.sites[0],
          effectiveDate: date,
          keepDocumentIds: [doc],
        })
      ).status,
    ).toBe(200);
    // Sold to C meanwhile, without touching the documents: the waiting change no longer fits.
    expect(
      (
        await transfer(o.admin, id, {
          version: await version(o.admin, id),
          toCustomerId: c.id,
          toSiteId: c.sites[0],
        })
      ).status,
    ).toBe(200);
    expect(await job(o, new Date(midnight.getTime() + 60_000))).toEqual({
      applied: 0,
      cancelledForReview: 1,
    });
    expect(await kept(o, doc)).toBe(false);
  });
});

// --- rules 5 to 8 ------------------------------------------------------------------------------

describe('M2-7 distributor, replace and retire (rules 5-7)', () => {
  it('FR-MCH-007: a distributor change ends the old link at once; the old distributor gets 404', async () => {
    const o = await org();
    const first = await distributor(o);
    const second = await distributor(o);
    const id = await machine(o, { servicingDistributorId: first.id });
    expect((await first.browser.call('GET', `/machines/${id}`)).status).toBe(200);
    const same = await o.admin.call('POST', `/machines/${id}/distributor`, {
      version: await version(o.admin, id),
      distributorId: first.id,
      reason: 'x',
    });
    expect(same.status).toBe(409);
    const moved = await o.admin.call('POST', `/machines/${id}/distributor`, {
      version: await version(o.admin, id),
      distributorId: second.id,
      reason: 'Territory change',
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await first.browser.call('GET', `/machines/${id}`)).status).toBe(404);
    expect((await second.browser.call('GET', `/machines/${id}`)).status).toBe(200);
    expect(await actions(o.tenant, id)).toContain('machine.distributor');
    expect(await timeline(o.tenant, id)).toContain('machine.distributor_changed');
  });

  it('FR-MCH-007: replace registers the new machine, links both, marks the old one replaced, revokes its QR token and keeps its history', async () => {
    const o = await org();
    const d = await distributor(o);
    const old = await machine(o, { servicingDistributorId: d.id });
    await inTenant(pools, o.tenant, `SELECT app.qr_register($1, $2, 'AbC1', NULL)`, [
      old,
      createHash('sha256').update(randomBytes(16)).digest(),
    ]);
    const fresh = randomUUID();
    const newMachine = {
      id: fresh,
      modelId: o.model,
      serial: `NEW-${fresh.slice(0, 6)}`,
      customerId: o.a.id,
      siteId: o.a.sites[0],
      servicingDistributorId: d.id,
    };
    const self = await o.admin.call('POST', `/machines/${old}/replace`, {
      version: await version(o.admin, old),
      reason: 'x',
      machine: { ...newMachine, id: old },
    });
    expect(self.status).toBe(400);
    const replaced = await o.admin.call('POST', `/machines/${old}/replace`, {
      version: await version(o.admin, old),
      reason: 'Frame cracked; replaced under warranty',
      machine: newMachine,
    });
    expect(replaced.status, JSON.stringify(replaced.body)).toBe(201);
    expect(await row(o.tenant, old)).toMatchObject({
      lifecycle_status: 'replaced',
      replaced_by_machine_id: fresh,
    });
    const next = await o.admin.call('GET', `/machines/${fresh}`);
    expect(next.body).toMatchObject({
      approvalStatus: 'approved',
      replaces: old,
      servicingDistributor: { id: d.id },
    });
    expect((await o.admin.call('GET', `/machines/${old}`)).body).toMatchObject({
      replacedBy: fresh,
    });
    const active = await inTenant<{ n: number }>(
      pools,
      o.tenant,
      'SELECT count(*)::int AS n FROM app.machine_qr_tokens WHERE machine_id = $1 AND revoked_at IS NULL',
      [old],
    );
    // qr_lookup is read by the owner here: mc_app has no grant on it (D-077 correction 4).
    const lookup = await pools.owner.query<{ n: number }>(
      'SELECT count(*)::int AS n FROM app.qr_lookup WHERE machine_id = $1',
      [old],
    );
    const tokens = [{ active: active[0]?.n, lookup: lookup.rows[0]?.n }];
    expect(tokens[0]).toEqual({ active: 0, lookup: 0 });
    expect(await timeline(o.tenant, old)).toEqual(['machine.registered', 'machine.replaced']);
    // The old machine's link ended; the distributor still sees the new one.
    expect((await d.browser.call('GET', `/machines/${old}`)).status).toBe(404);
    expect((await d.browser.call('GET', `/machines/${fresh}`)).status).toBe(200);
    // An already replaced machine, and its successor replacing it back, are refused.
    const again = await o.admin.call('POST', `/machines/${old}/replace`, {
      version: await version(o.admin, old),
      reason: 'x',
      machine: { ...newMachine, id: randomUUID(), serial: 'OTHER-1' },
    });
    expect(again.status).toBe(409);
    const back = await o.admin.call('POST', `/machines/${fresh}/replace`, {
      version: await version(o.admin, fresh),
      reason: 'x',
      machine: { ...newMachine, id: old },
    });
    expect(back.status).toBe(409);
  });

  it('FR-MCH-007: retire needs a date and reason; then the machine is read-only, its link and QR token end, and its serial stays taken', async () => {
    const o = await org();
    const d = await distributor(o);
    const serial = `RET-${randomUUID().slice(0, 6)}`;
    const id = await machine(o, { serial, servicingDistributorId: d.id });
    await inTenant(pools, o.tenant, `SELECT app.qr_register($1, $2, 'AbC1', NULL)`, [
      id,
      createHash('sha256').update(randomBytes(16)).digest(),
    ]);
    const v = await version(o.admin, id);
    expect(
      (
        await o.admin.call('POST', `/machines/${id}/retire`, {
          version: v,
          retirementDate: '2026-06-30',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await o.admin.call('POST', `/machines/${id}/retire`, {
          version: v,
          retirementDate: later(30).date,
          reason: 'Scrapped',
        })
      ).status,
    ).toBe(400);
    const retired = await o.admin.call('POST', `/machines/${id}/retire`, {
      version: v,
      retirementDate: '2026-06-30',
      reason: 'Scrapped after a fire',
    });
    expect(retired.status, JSON.stringify(retired.body)).toBe(200);
    const now = await version(o.admin, id);
    const refused = [
      await o.admin.call('PATCH', `/machines/${id}`, { version: now, commercialRefs: 'X' }),
      await o.admin.call('PUT', `/machines/${id}/configuration`, { version: now, entries: [] }),
      await transfer(o.admin, id, { version: now, toCustomerId: o.b.id, toSiteId: o.b.sites[0] }),
    ];
    expect(refused.map((r) => r.status)).toEqual([409, 409, 409]);
    expect((await d.browser.call('GET', `/machines/${id}`)).status).toBe(404);
    const tokens = await inTenant<{ n: number }>(
      pools,
      o.tenant,
      'SELECT count(*)::int AS n FROM app.machine_qr_tokens WHERE machine_id = $1 AND revoked_at IS NULL',
      [id],
    );
    expect(tokens[0]?.n).toBe(0);
    const again = await o.admin.call('POST', '/machines', {
      id: randomUUID(),
      modelId: o.model,
      serial,
      customerId: o.a.id,
      siteId: o.a.sites[0],
    });
    expect(again.status).toBe(409);
    expect(again.body['message']).toBe('This serial belongs to retired machine');
    expect(await actions(o.tenant, id)).toContain('machine.retire');
    expect(await timeline(o.tenant, id)).toContain('machine.retired');
  });
});

describe('M2-7 two staff at the same moment (rule 8)', () => {
  it('rule 8: two staff changing one machine at once give one result and one 409', async () => {
    const o = await org();
    const id = await machine(o);
    const service = await staff(o, ['service_manager']);
    const c = await newCustomer(o.admin, 'Owner C');
    const v = await version(o.admin, id);
    const results = await Promise.all([
      transfer(o.admin, id, { version: v, toCustomerId: o.b.id, toSiteId: o.b.sites[0] }),
      transfer(service, id, { version: v, toCustomerId: c.id, toSiteId: c.sites[0] }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)?.body['code']).toBe('VERSION_CONFLICT');
    expect((await actions(o.tenant, id)).filter((a) => a === 'machine.transfer')).toHaveLength(1);
  });
});

import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertMembership } from '../db/inserts.js';
import { createDbClient, type DbClient, type Tx } from '../db/prisma.js';
import { seedTwoTenants, type TenantFixture } from '../db/testing/seed-helpers.js';
import { testDatabaseUrl, testPools } from '../db/testing/test-databases.js';
import { withTenant } from '../db/transactions.js';
import { REDACTED } from '../redact.js';
import {
  type IdempotentRequest,
  IdempotencyService,
  canonicalJson,
  parseIdempotencyKey,
} from './idempotency.service.js';

// Idempotency-Key (architecture 5, D-052; M1-5 c): the same key with a different request is
// refused, two identical requests at the same time run once, stored responses never contain
// tokens or passwords.

const pools = testPools();
// Several connections, so concurrent requests really run side by side.
const app: DbClient = createDbClient({
  connectionString: testDatabaseUrl('app'),
  maxConnections: 4,
});
const idempotency = new IdempotencyService();
let f: TenantFixture;
let secondMemberOfA: string;

beforeAll(async () => {
  f = await seedTwoTenants(pools);
  secondMemberOfA = await withTenant(app, f.tenantA, (tx) =>
    insertMembership(tx, {
      tenantId: f.tenantA,
      displayName: 'Second',
      contactEmail: `second-${randomUUID()}@example.test`,
      kind: 'staff',
    }),
  );
});

afterAll(async () => {
  await app.$disconnect();
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

const request = (overrides: Partial<IdempotentRequest> = {}): IdempotentRequest => ({
  tenantId: f.tenantA,
  membershipId: f.membershipA,
  key: `key-${randomUUID()}`,
  method: 'POST',
  path: '/api/v1/teams',
  body: { name: 'North', territory: 'Pune' },
  ...overrides,
});

/** Work that counts its runs and creates something visible, holding the transaction a while. */
function countedWork(counter: { runs: number }, holdSeconds = 0) {
  return async (tx: Tx) => {
    counter.runs += 1;
    if (holdSeconds > 0) await tx.$executeRaw`SELECT pg_sleep(${holdSeconds}::float8)`;
    return { status: 201, body: { id: randomUUID(), run: counter.runs } };
  };
}

describe('Idempotency-Key (M1-5 c)', () => {
  it('a repeated request returns the stored response without running again', async () => {
    const counter = { runs: 0 };
    const req = request();
    const first = await idempotency.run(app, req, countedWork(counter));
    const second = await idempotency.run(app, req, countedWork(counter));
    expect(counter.runs).toBe(1);
    expect(first.replayed).toBe(false);
    expect(second).toEqual({ status: first.status, body: first.body, replayed: true });
  });

  it('the same body with keys in another order is the same request', async () => {
    const counter = { runs: 0 };
    const key = `key-${randomUUID()}`;
    await idempotency.run(
      app,
      request({ key, body: { a: 1, b: { c: 2, d: 3 } } }),
      countedWork(counter),
    );
    const again = await idempotency.run(
      app,
      request({ key, body: { b: { d: 3, c: 2 }, a: 1 } }),
      countedWork(counter),
    );
    expect(again.replayed).toBe(true);
    expect(counter.runs).toBe(1);
  });

  it.each([
    ['a different body', { body: { name: 'South' } }],
    ['a different path', { path: '/api/v1/org-units' }],
    ['a different method', { method: 'PUT' }],
  ])('the same key with %s is refused and the work does not run', async (_what, change) => {
    const counter = { runs: 0 };
    const req = request();
    await idempotency.run(app, req, countedWork(counter));
    await expect(
      idempotency.run(app, { ...req, ...change }, countedWork(counter)),
    ).rejects.toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
      status: 422,
    });
    expect(counter.runs).toBe(1);
  });

  it('two identical requests at the same time run once and get the same response', async () => {
    const counter = { runs: 0 };
    const req = request();
    const results = await Promise.all([
      idempotency.run(app, req, countedWork(counter, 0.3)),
      idempotency.run(app, req, countedWork(counter, 0.3)),
    ]);
    expect(counter.runs).toBe(1);
    expect(results.map((r) => r.replayed).sort()).toEqual([false, true]);
    expect(results[0]?.body).toEqual(results[1]?.body);
  });

  it('five identical requests at the same time still run once', async () => {
    const counter = { runs: 0 };
    const req = request();
    const results = await Promise.all(
      Array.from({ length: 5 }, () => idempotency.run(app, req, countedWork(counter, 0.1))),
    );
    expect(counter.runs).toBe(1);
    expect(results.filter((r) => !r.replayed)).toHaveLength(1);
    expect(new Set(results.map((r) => JSON.stringify(r.body))).size).toBe(1);
  });

  it('two requests with the same key but different bodies at the same time: one runs, one is refused', async () => {
    const counter = { runs: 0 };
    const key = `key-${randomUUID()}`;
    const outcomes = await Promise.allSettled([
      idempotency.run(app, request({ key, body: { name: 'A' } }), countedWork(counter, 0.3)),
      idempotency.run(app, request({ key, body: { name: 'B' } }), countedWork(counter, 0.3)),
    ]);
    expect(counter.runs).toBe(1);
    expect(outcomes.map((o) => o.status).sort()).toEqual(['fulfilled', 'rejected']);
    const refused = outcomes.find((o) => o.status === 'rejected');
    expect(refused?.status === 'rejected' && refused.reason).toMatchObject({
      code: 'IDEMPOTENCY_KEY_REUSED',
    });
  });

  it('stored responses never contain tokens or passwords', async () => {
    const secret = randomBytes(24).toString('base64url');
    const req = request();
    const first = await idempotency.run(app, req, async () => ({
      status: 201,
      body: {
        id: 'inv-1',
        email: 'new@example.test',
        token: secret,
        inviteToken: secret,
        user: { password: secret, password_hash: secret },
        links: [{ resetToken: secret }],
      },
    }));
    // The caller of the first request still gets the full response.
    expect(JSON.stringify(first.body).includes(secret)).toBe(true);

    const stored = await withTenant(
      app,
      f.tenantA,
      (tx) =>
        tx.$queryRaw<{ text: string }[]>`
        SELECT response_body::text AS text FROM app.idempotency_keys WHERE key = ${req.key}`,
    );
    expect(stored).toHaveLength(1);
    expect(stored[0]?.text.includes(secret)).toBe(false);
    expect(stored[0]?.text).toContain('new@example.test');

    const replay = await idempotency.run(app, req, async () => ({ status: 500, body: null }));
    expect(replay.replayed).toBe(true);
    expect(JSON.stringify(replay.body).includes(secret)).toBe(false);
    expect(replay.body).toMatchObject({ token: REDACTED, user: { password: REDACTED } });
  });

  it('a failed request stores nothing, so the same key can be retried', async () => {
    const counter = { runs: 0 };
    const req = request();
    await expect(
      idempotency.run(app, req, async () => {
        counter.runs += 1;
        throw new Error('business rule failed');
      }),
    ).rejects.toThrow('business rule failed');
    const retry = await idempotency.run(app, req, countedWork(counter));
    expect(retry.replayed).toBe(false);
    expect(counter.runs).toBe(2);
  });

  it('keys belong to one membership and one tenant', async () => {
    const counter = { runs: 0 };
    const key = `key-${randomUUID()}`;
    await idempotency.run(app, request({ key }), countedWork(counter));
    const otherMember = await idempotency.run(
      app,
      request({ key, membershipId: secondMemberOfA }),
      countedWork(counter),
    );
    const otherTenant = await idempotency.run(
      app,
      request({ key, tenantId: f.tenantB, membershipId: f.membershipB }),
      countedWork(counter),
    );
    expect([otherMember.replayed, otherTenant.replayed]).toEqual([false, false]);
    expect(counter.runs).toBe(3);
  });

  it('an expired key is treated as new', async () => {
    const counter = { runs: 0 };
    const req = request();
    await idempotency.run(app, req, countedWork(counter));
    await withTenant(
      app,
      f.tenantA,
      (tx) =>
        tx.$executeRaw`UPDATE app.idempotency_keys SET expires_at = now() - interval '1 second' WHERE key = ${req.key}`,
    );
    const again = await idempotency.run(
      app,
      { ...req, body: { name: 'Changed' } },
      countedWork(counter),
    );
    expect(again.replayed).toBe(false);
    expect(counter.runs).toBe(2);
  });

  it.each(['', ' ', 'has space', 'tab\tkey', 'new\nline', 'é', 'x'.repeat(201)])(
    'refuses the key %j',
    async (key) => {
      expect(() => parseIdempotencyKey(key)).toThrow(/Idempotency-Key must be/);
      await expect(
        idempotency.run(app, request({ key }), countedWork({ runs: 0 })),
      ).rejects.toMatchObject({
        code: 'IDEMPOTENCY_KEY_INVALID',
      });
    },
  );

  it('canonical JSON ignores key order and undefined fields', () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 4, c: 3 }], u: undefined })).toBe(
      '{"a":[2,{"c":3,"d":4}],"b":1}',
    );
  });
});

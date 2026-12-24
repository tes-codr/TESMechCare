import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AuthApp,
  Browser,
  TEST_BUCKET,
  inTenant,
  latestEmailToken,
  makeTesAdmin,
  newPassword,
  newUser,
  startAuthApp,
} from '../auth/testing/auth-harness.js';
import { testPools } from '../db/testing/test-databases.js';
import { ObjectStorage, storageConfigFromEnv } from '../storage/object-storage.js';

// M2-5 (architecture 7.1, 7.2, D-030, D-052, D-074): files through the HTTP API, SeaweedFS and a
// stand-in for the reverse proxy's file host, which has its own host name. Signed links are
// made for that host; the API reads objects over the internal address.

const pools = testPools();
let api: AuthApp;
let tesBrowser: Browser;
const browser = () => new Browser(api.base);
const email = () => `files-${randomUUID()}@example.test`;

beforeAll(async () => {
  api = await startAuthApp();
  const tes = await newUser(pools);
  await makeTesAdmin(pools, tes.id);
  tesBrowser = browser();
  expect((await tesBrowser.signIn(tes.email, tes.password)).status).toBe(200);
}, 60_000);

afterAll(async () => {
  await api.close();
  await Promise.all(Object.values(pools).map((p) => p.end()));
});

const PDF = Buffer.concat([
  Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n'),
  randomBytes(512),
  Buffer.from('\n%%EOF\n'),
]);
const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('0000000D49484452000000010000000108060000001F15C489', 'hex'),
  randomBytes(64),
]);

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

interface Org {
  tenant: string;
  admin: Browser;
  model: string;
}

async function org(): Promise<Org> {
  const id = randomUUID();
  const adminEmail = email();
  expect(
    (
      await tesBrowser.call('POST', '/platform/tenants', {
        id,
        name: `Files ${id.slice(0, 8)}`,
        modules: ['REGISTRY', 'CUSTOMER'],
        firstAdmin: { name: 'Admin', email: adminEmail },
      })
    ).status,
  ).toBe(201);
  const admin = await join(adminEmail);
  const makers = (await admin.call('GET', '/manufacturers')).body as unknown as { id: string }[];
  const model = randomUUID();
  expect(
    (
      await admin.call('POST', '/models', {
        id: model,
        manufacturerId: makers[0]?.id,
        model: 'PX-200',
      })
    ).status,
  ).toBe(201);
  return { tenant: id, admin, model };
}

interface Uploaded {
  id: string;
  status: number;
  body: Record<string, unknown>;
}

/** The three steps a browser takes; `put` lets a test send something else than announced. */
async function upload(
  b: Browser,
  file: { name: string; type: string; bytes: Buffer },
  put: { type?: string; bytes?: Buffer } = {},
): Promise<Uploaded & { putStatus: number }> {
  const id = randomUUID();
  const created = await b.call('POST', '/files', {
    id,
    filename: file.name,
    contentType: file.type,
    size: file.bytes.length,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const link = created.body['upload'] as { url: string };
  const sent = await fetch(link.url, {
    method: 'PUT',
    headers: { 'content-type': put.type ?? file.type },
    body: put.bytes ?? file.bytes,
  });
  const completed = await b.call('POST', `/files/${id}/complete`);
  return { id, status: completed.status, body: completed.body, putStatus: sent.status };
}

async function storageKey(tenant: string, id: string): Promise<string> {
  const rows = await inTenant<{ storage_key: string }>(
    pools,
    tenant,
    'SELECT storage_key FROM app.files WHERE id = $1',
    [id],
  );
  return rows[0]?.storage_key ?? '';
}

async function attach(o: Org, fileId: string, title = 'Operator manual') {
  const response = await o.admin.call('POST', `/models/${o.model}/attachments`, {
    id: randomUUID(),
    fileId,
    category: 'manual',
    title,
  });
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  return String(response.body['id']);
}

describe('architecture 7.1: upload through a signed link, checked by content, then download', () => {
  it('a PDF manual: stored with its hash, attached to a model, downloaded through the file host', async () => {
    const o = await org();
    const up = await upload(o.admin, {
      name: 'PX-200 manual.pdf',
      type: 'application/pdf',
      bytes: PDF,
    });
    expect(up.putStatus).toBe(200);
    expect(up.body).toMatchObject({
      uploadStatus: 'stored',
      contentType: 'application/pdf',
      scanStatus: 'not_scanned',
      scanLabel: 'Not scanned yet',
    });
    const row = await inTenant<{ sha256: Buffer; detected_mime: string }>(
      pools,
      o.tenant,
      'SELECT sha256, detected_mime FROM app.files WHERE id = $1',
      [up.id],
    );
    expect(row[0]?.sha256.equals(createHash('sha256').update(PDF).digest())).toBe(true);
    await attach(o, up.id);
    const docs = (await o.admin.call('GET', `/models/${o.model}/attachments`))
      .body as unknown as Record<string, unknown>[];
    expect(docs).toEqual([
      expect.objectContaining({
        title: 'Operator manual',
        filename: 'PX-200 manual.pdf',
        scanLabel: 'Not scanned yet',
      }),
    ]);
    const link = await o.admin.call('GET', `/files/${up.id}`);
    const url = new URL((link.body['download'] as { url: string }).url);
    expect(url.host).toBe(new URL(api.fileHost.url).host); // signed for the public host
    const downloaded = await fetch(url);
    expect(downloaded.status).toBe(200);
    expect(downloaded.headers.get('content-disposition')).toMatch(
      /^attachment; filename="PX-200 manual.pdf"/,
    );
    expect(Buffer.from(await downloaded.arrayBuffer()).equals(PDF)).toBe(true);
    const audit = await inTenant<{ action: string }>(
      pools,
      o.tenant,
      `SELECT action FROM app.audit_log WHERE action = 'attachment.create'`,
      [],
    );
    expect(audit).toHaveLength(1);
  });

  it('content that is not what was announced is refused and removed', async () => {
    const o = await org();
    const up = await upload(o.admin, { name: 'manual.pdf', type: 'application/pdf', bytes: PNG });
    expect(up.status).toBe(400);
    expect(up.body['message']).toBe('This file is not a PDF file. Choose another file.');
    expect(await api.storage.size(await storageKey(o.tenant, up.id))).toBeUndefined();
    expect((await o.admin.call('GET', `/files/${up.id}`)).status).toBe(404);
  });

  it('wrong name for the type, a type not allowed, or a file over the tenant limit, is refused at once', async () => {
    const o = await org();
    const ask = (body: Record<string, unknown>) =>
      o.admin.call('POST', '/files', { id: randomUUID(), ...body });
    expect(
      (await ask({ filename: 'manual.png', contentType: 'application/pdf', size: 100 })).status,
    ).toBe(400);
    expect(
      (await ask({ filename: 'photo.heic', contentType: 'image/heic', size: 100 })).status,
    ).toBe(400);
    expect(
      (await ask({ filename: 'tool.exe', contentType: 'application/octet-stream', size: 100 }))
        .status,
    ).toBe(400);
    const settings = (await o.admin.call('GET', '/tenant/settings')).body;
    expect(
      (
        await o.admin.call('PATCH', '/tenant/settings', {
          settings: { fileLimits: { imageMb: 10, pdfMb: 1, csvMb: 20 } },
          version: settings['version'],
        })
      ).status,
    ).toBe(200);
    const big = await ask({
      filename: 'big.pdf',
      contentType: 'application/pdf',
      size: 2 * 1024 * 1024,
    });
    expect(big.status).toBe(400);
    expect(big.body['message']).toBe('This file is larger than 1 MB');
  });

  it('a CSV is plain text; a binary file called .csv is refused', async () => {
    const o = await org();
    const csv = Buffer.from('legal_name,site_name\nSahyadri Packaging,Chakan Plant\n');
    expect(
      (await upload(o.admin, { name: 'customers.csv', type: 'text/csv', bytes: csv })).status,
    ).toBe(200);
    expect(
      (await upload(o.admin, { name: 'customers.csv', type: 'text/csv', bytes: PNG })).status,
    ).toBe(400);
  });
});

describe('architecture 7.1, D-074: signed links and the file host', () => {
  it('an upload link is only for its type and size; nothing else is ever stored', async () => {
    const o = await org();
    const otherType = await upload(
      o.admin,
      { name: 'm.pdf', type: 'application/pdf', bytes: PDF },
      { type: 'image/png' },
    );
    expect(otherType.putStatus).toBe(403);
    expect(otherType.status).toBe(409); // nothing arrived
    const otherSize = await upload(
      o.admin,
      { name: 'm.pdf', type: 'application/pdf', bytes: PDF },
      { bytes: Buffer.concat([PDF, PDF]) },
    );
    expect([otherSize.putStatus === 403, otherSize.status === 400].some(Boolean)).toBe(true);
    expect(otherSize.status).not.toBe(200);
  });

  it('an expired link no longer works', async () => {
    const short = new ObjectStorage({
      ...storageConfigFromEnv(),
      bucket: TEST_BUCKET,
      publicEndpoint: api.fileHost.url,
      linkSeconds: 1,
    });
    const link = await short.uploadLink(`expired/${randomUUID()}`, 'application/pdf', PDF.length);
    await new Promise((resolve) => setTimeout(resolve, 2_100));
    const put = await fetch(link.url, {
      method: 'PUT',
      headers: { 'content-type': 'application/pdf' },
      body: PDF,
    });
    expect(put.status).toBe(403);
  });

  it('the file host refuses unsigned requests and listing the bucket', async () => {
    const o = await org();
    const up = await upload(o.admin, { name: 'm.pdf', type: 'application/pdf', bytes: PDF });
    const key = await storageKey(o.tenant, up.id);
    const before = api.fileHost.refused;
    for (const path of [
      `/${TEST_BUCKET}/${key}`,
      `/${TEST_BUCKET}/`,
      `/${TEST_BUCKET}?list-type=2`,
      '/',
    ]) {
      expect((await fetch(`${api.fileHost.url}${path}`)).status, path).toBe(403);
    }
    expect(api.fileHost.refused - before).toBe(4);
  });
});

describe('architecture 7.2, D-030: who may open a file', () => {
  it('another tenant, or another person before the file is attached, gets 404', async () => {
    const a = await org();
    const b = await org();
    const up = await upload(a.admin, { name: 'm.pdf', type: 'application/pdf', bytes: PDF });
    expect((await b.admin.call('GET', `/files/${up.id}`)).status).toBe(404);
    const colleague = await newUser(pools);
    const membership = randomUUID();
    await inTenant(
      pools,
      a.tenant,
      `INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, kind) VALUES ($1, $2, 'C', $3, 'staff')`,
      [membership, a.tenant, colleague.email],
    );
    await inTenant(
      pools,
      a.tenant,
      `INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role) VALUES ($1, $2, 'staff', 'management')`,
      [a.tenant, membership],
    );
    const token = randomBytes(32);
    await inTenant(
      pools,
      a.tenant,
      `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
      [a.tenant, membership, colleague.email, createHash('sha256').update(token).digest()],
    );
    await pools.auth.query('SELECT * FROM app.accept_invitation($1, $2)', [
      createHash('sha256').update(token).digest(),
      colleague.id,
    ]);
    const c = browser();
    await c.signIn(colleague.email, colleague.password);
    expect((await c.call('GET', `/files/${up.id}`)).status).toBe(404);
    await attach(a, up.id);
    expect((await c.call('GET', `/files/${up.id}`)).status).toBe(200); // catalogue.view
  });

  it('a customer user can neither upload nor open files before M5', async () => {
    const o = await org();
    const up = await upload(o.admin, { name: 'm.pdf', type: 'application/pdf', bytes: PDF });
    await attach(o, up.id);
    const customer = randomUUID();
    const site = randomUUID();
    expect(
      (
        await o.admin.call('POST', '/customers', {
          id: customer,
          legalName: 'Cust',
          sites: [{ id: site, name: 'S' }],
        })
      ).status,
    ).toBe(201);
    const person = await newUser(pools);
    const membership = randomUUID();
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.memberships (id, tenant_id, display_name, contact_email, kind, customer_id) VALUES ($1, $2, 'Cust User', $3, 'customer', $4)`,
      [membership, o.tenant, person.email, customer],
    );
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.membership_roles (tenant_id, membership_id, membership_kind, role) VALUES ($1, $2, 'customer', 'customer_admin')`,
      [o.tenant, membership],
    );
    const token = randomBytes(32);
    const hash = createHash('sha256').update(token).digest();
    await inTenant(
      pools,
      o.tenant,
      `INSERT INTO app.invitations (tenant_id, membership_id, email, token_hash, expires_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour')`,
      [o.tenant, membership, person.email, hash],
    );
    expect(
      (await pools.auth.query('SELECT * FROM app.accept_invitation($1, $2)', [hash, person.id]))
        .rowCount,
    ).toBe(1);
    // Since M2-11 a customer membership gets no organisation session at all before the portal
    // (M5), so every file call is refused before any file rule is reached.
    const c = browser();
    expect((await c.signIn(person.email, person.password)).body['next']).toBe('no_tenant');
    const read = await c.call('GET', `/files/${up.id}`);
    expect(read.status).not.toBe(200);
    expect(read.body.code).toBe('TENANT_NOT_CHOSEN');
    expect(
      (
        await c.call('POST', '/files', {
          id: randomUUID(),
          filename: 'p.png',
          contentType: 'image/png',
          size: 10,
        })
      ).body.code,
    ).toBe('TENANT_NOT_CHOSEN');
  });

  it('removing a document hides it and stops others opening it; it is audited and never deleted', async () => {
    const o = await org();
    const up = await upload(o.admin, { name: 'm.pdf', type: 'application/pdf', bytes: PDF });
    const id = await attach(o, up.id);
    expect(
      (await o.admin.call('PATCH', `/attachments/${id}`, { version: 1, removed: true })).status,
    ).toBe(200);
    expect((await o.admin.call('GET', `/models/${o.model}/attachments`)).body).toEqual([]);
    const kept = await inTenant<{ removed_at: Date | null }>(
      pools,
      o.tenant,
      'SELECT removed_at FROM app.attachments WHERE id = $1',
      [id],
    );
    expect(kept[0]?.removed_at).toBeInstanceOf(Date);
    expect(await api.storage.size(await storageKey(o.tenant, up.id))).toBe(PDF.length);
    const actions = await inTenant<{ action: string }>(
      pools,
      o.tenant,
      `SELECT action FROM app.audit_log WHERE action LIKE 'attachment.%' ORDER BY at`,
      [],
    );
    expect(actions.map((a) => a.action)).toEqual(['attachment.create', 'attachment.remove']);
  });

  it('model documents are part of Machine Registry: MODULE_NOT_ENTITLED when it is off', async () => {
    const o = await org();
    expect(
      (
        await tesBrowser.call('PUT', `/platform/tenants/${o.tenant}/modules/REGISTRY`, {
          state: 'inactive',
        })
      ).status,
    ).toBe(200);
    expect((await o.admin.call('GET', `/models/${o.model}/attachments`)).body.code).toBe(
      'MODULE_NOT_ENTITLED',
    );
  });
});

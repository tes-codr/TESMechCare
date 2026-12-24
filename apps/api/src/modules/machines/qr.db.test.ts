import { createHash, randomUUID } from 'node:crypto';
import QRCode from 'qrcode';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  type AuthApp,
  Browser,
  ORIGIN,
  addMember,
  inTenant,
  latestEmailToken,
  makeTesAdmin,
  newPassword,
  newUser,
  startAuthApp,
  usePlatformSettings,
} from '../../common/auth/testing/auth-harness.js';
import { testPools } from '../../common/db/testing/test-databases.js';

// M2-9 (FR-MCH-005, D-040, D-077; the owner's rules 1-7): QR labels, the public card and the
// signed-in scan, through the HTTP API on the test database.

const pools = testPools();
let api: AuthApp;
let tesBrowser: Browser;
const browser = (ip?: string) => (ip ? new Browser(api.base, ip) : new Browser(api.base));
const email = () => `qr-${randomUUID()}@example.test`;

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

async function join(address: string, ip?: string): Promise<Browser> {
  const token = await latestEmailToken(pools, api.keyring, address, 'invitation');
  const password = newPassword();
  const b = browser(ip);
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
  name: string;
  admin: Browser;
  model: string;
  customer: string;
  site: string;
}

async function org(ip?: string): Promise<Org> {
  const tenant = randomUUID();
  const name = `Labels ${tenant.slice(0, 8)}`;
  const adminEmail = email();
  const created = await tesBrowser.call('POST', '/platform/tenants', {
    id: tenant,
    name,
    modules: ['REGISTRY', 'CUSTOMER'],
    firstAdmin: { name: 'Admin', email: adminEmail },
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  const admin = await join(adminEmail, ip);
  await inTenant(
    pools,
    tenant,
    `UPDATE app.tenants SET service_phone = '+911234567890' WHERE id = $1`,
    [tenant],
  );
  const makers = (await admin.call('GET', '/manufacturers')).body as unknown as {
    id: string;
    is_own_brand: boolean;
  }[];
  const model = randomUUID();
  await admin.call('POST', '/models', {
    id: model,
    manufacturerId: makers.find((m) => m.is_own_brand)?.id,
    model: `QR-${model.slice(0, 4)}`,
  });
  const customer = randomUUID();
  const site = randomUUID();
  await admin.call('POST', '/customers', {
    id: customer,
    legalName: 'Narmada Foods Pvt Ltd',
    sites: [{ id: site, name: 'Indore Unit' }],
  });
  return { tenant, name, admin, model, customer, site };
}

async function machine(o: Org): Promise<string> {
  const id = randomUUID();
  const created = await o.admin.call('POST', '/machines', {
    id,
    modelId: o.model,
    serial: `QRS-${id.slice(0, 8)}`,
    customerId: o.customer,
    siteId: o.site,
  });
  expect(created.status, JSON.stringify(created.body)).toBe(201);
  return id;
}

interface IssuedLabel {
  url: string;
  hint: string;
  svg: string;
  tenantName: string;
  model: string;
  servicePhone: string | null;
}

async function issue(o: Org, id: string, reason?: string): Promise<IssuedLabel> {
  const r = await o.admin.call('POST', `/machines/${id}/qr`, reason ? { reason } : {});
  expect(r.status, JSON.stringify(r.body)).toBe(201);
  return r.body as unknown as IssuedLabel;
}

const tokenOf = (label: IssuedLabel) => label.url.split('/q/')[1] ?? '';

/** The public card, signed out (from this address, when given). */
const card = (token: string, ip?: string) => browser(ip).call('GET', `/public/qr/${token}`);

/**
 * Reads the QR symbol back from the label's SVG (rows of dark runs in one path) and returns
 * the URL whose symbol has exactly these modules. qrcode draws a deterministic symbol for a
 * text and error level, so matching every module proves the label encodes that URL.
 */
function svgModules(svg: string): { size: number; dark: Set<string> } {
  const size = Number(/viewBox="0 0 (\d+) \1"/.exec(svg)?.[1]);
  const path = /<path stroke="#000000" d="([^"]+)"/.exec(svg)?.[1] ?? '';
  const dark = new Set<string>();
  let x = 0;
  let y = 0;
  for (const [, op, a, b] of path.matchAll(/([Mmh])(-?[\d.]+)(?: (-?[\d.]+))?/g)) {
    if (op === 'M') {
      x = Number(a);
      y = Number(b) - 0.5;
    } else if (op === 'm') {
      x += Number(a);
      y += Number(b);
    } else {
      for (let i = 0; i < Number(a); i += 1) dark.add(`${x + i},${y}`);
      x += Number(a);
    }
  }
  return { size, dark };
}

function encodes(svg: string, url: string): boolean {
  const read = svgModules(svg);
  const symbol = QRCode.create(url, { errorCorrectionLevel: 'M' });
  if (symbol.modules.size !== read.size) return false;
  for (let row = 0; row < read.size; row += 1) {
    for (let col = 0; col < read.size; col += 1) {
      const darkInSymbol = symbol.modules.data[row * read.size + col] === 1;
      if (darkInSymbol !== read.dark.has(`${col},${row}`)) return false;
    }
  }
  return true;
}

describe('M2-9 tokens and labels (rules 1, 6, 7)', () => {
  it('FR-MCH-005: a 22-character base64url token; only its SHA-256 and hint are stored', async () => {
    const o = await org();
    const id = await machine(o);
    const label = await issue(o, id);
    const token = tokenOf(label);
    expect(token).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(label.url).toBe(`${ORIGIN}/q/${token}`);
    expect(label.hint).toBe(token.slice(-4));
    const rows = await inTenant<{ token_hash: Buffer; hint: string }>(
      pools,
      o.tenant,
      'SELECT token_hash, hint FROM app.machine_qr_tokens WHERE machine_id = $1 AND revoked_at IS NULL',
      [id],
    );
    expect(rows[0]?.token_hash.equals(createHash('sha256').update(token).digest())).toBe(true);
    const audit = await inTenant<{ text: string }>(
      pools,
      o.tenant,
      `SELECT action || coalesce(before::text, '') || coalesce(after::text, '') AS text
       FROM app.audit_log WHERE entity_id = $1`,
      [id],
    );
    expect(audit.map((a) => a.text).join(' ')).not.toContain(token);
  });

  it('FR-MCH-005: the printed label decodes to the URL, which opens the right machine', async () => {
    const o = await org();
    const first = await machine(o);
    const second = await machine(o);
    await issue(o, first);
    const label = await issue(o, second);
    expect(label).toMatchObject({ tenantName: o.name, servicePhone: '+911234567890' });
    expect(label.model).toMatch(/^QR-/);
    expect(encodes(label.svg, label.url)).toBe(true);
    expect(encodes(label.svg, `${label.url}x`)).toBe(false);
    const scanned = await o.admin.call('GET', `/machines/by-qr/${tokenOf(label)}`);
    expect(scanned.body).toEqual({ machineId: second });
  });

  it('FR-MCH-005: an A4 sheet labels the machines without one and lists the others', async () => {
    const o = await org();
    const ids = [await machine(o), await machine(o), await machine(o)];
    await issue(o, ids[0] ?? '');
    const sheet = await o.admin.call('POST', '/machines/qr/labels', { machineIds: ids });
    expect(sheet.status, JSON.stringify(sheet.body)).toBe(201);
    expect((sheet.body['labels'] as IssuedLabel[]).length).toBe(2);
    expect(sheet.body['skipped']).toEqual([
      { machineId: ids[0], why: 'Already has a label; replace it from its page' },
    ]);
  });

  it('rule 7: issue, replace and remove are audited and on the timeline; replace and remove need a reason', async () => {
    const o = await org();
    const id = await machine(o);
    await issue(o, id);
    expect((await o.admin.call('POST', `/machines/${id}/qr`, {})).status).toBe(400);
    await issue(o, id, 'Label damaged');
    expect((await o.admin.call('POST', `/machines/${id}/qr/remove`, {})).status).toBe(400);
    expect(
      (await o.admin.call('POST', `/machines/${id}/qr/remove`, { reason: 'Machine repainted' }))
        .status,
    ).toBe(200);
    const audit = await inTenant<{ action: string; reason: string | null }>(
      pools,
      o.tenant,
      `SELECT action, reason FROM app.audit_log WHERE entity_id = $1 AND action LIKE 'machine_qr.%' ORDER BY at`,
      [id],
    );
    expect(audit).toEqual([
      { action: 'machine_qr.issue', reason: null },
      { action: 'machine_qr.replace', reason: 'Label damaged' },
      { action: 'machine_qr.remove', reason: 'Machine repainted' },
    ]);
    const events = await inTenant<{ kind: string }>(
      pools,
      o.tenant,
      `SELECT kind FROM app.machine_activity_events WHERE machine_id = $1 AND kind LIKE 'machine.qr_%' ORDER BY recorded_at`,
      [id],
    );
    expect(events.map((e) => e.kind)).toEqual([
      'machine.qr_issued',
      'machine.qr_replaced',
      'machine.qr_removed',
    ]);
  });
});

describe('M2-9 replace, retire and the public card (rules 2, 3)', () => {
  it('rule 2: replacing stops the old label at once, public and signed in', async () => {
    const o = await org();
    const id = await machine(o);
    const old = await issue(o, id);
    const fresh = await issue(o, id, 'Label faded');
    expect((await card(tokenOf(old))).body['message']).toBe('This label is not in use');
    expect((await o.admin.call('GET', `/machines/by-qr/${tokenOf(old)}`)).status).toBe(404);
    expect((await card(tokenOf(fresh))).status).toBe(200);
  });

  it('rule 2: a retired machine’s label shows "This label is not in use"', async () => {
    const o = await org();
    const id = await machine(o);
    const label = await issue(o, id);
    const v = (await o.admin.call('GET', `/machines/${id}`)).body['version'] as number;
    expect(
      (
        await o.admin.call('POST', `/machines/${id}/retire`, {
          version: v,
          retirementDate: '2026-12-01',
          reason: 'Scrapped',
        })
      ).status,
    ).toBe(200);
    const after = await card(tokenOf(label));
    expect(after.status).toBe(404);
    expect(after.body['message']).toBe('This label is not in use');
  });

  it('rule 3: only the logo, tenant name, model and service phone; no-store and noindex; logo by a signed link', async () => {
    const o = await org();
    const id = await machine(o);
    // A 1 x 1 PNG as the tenant's logo.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
      'base64',
    );
    const fileId = randomUUID();
    const upload = await o.admin.call('POST', '/files', {
      id: fileId,
      filename: 'logo.png',
      contentType: 'image/png',
      size: png.length,
    });
    await fetch((upload.body['upload'] as { url: string }).url, {
      method: 'PUT',
      headers: { 'content-type': 'image/png' },
      body: png,
    });
    expect((await o.admin.call('POST', `/files/${fileId}/complete`)).status).toBe(200);
    await inTenant(pools, o.tenant, 'UPDATE app.tenants SET logo_file_id = $2 WHERE id = $1', [
      o.tenant,
      fileId,
    ]);
    const label = await issue(o, id);
    const response = await fetch(`${api.base}/public/qr/${tokenOf(label)}`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    const body = (await response.json()) as Record<string, unknown>;
    expect(Object.keys(body).sort()).toEqual(['logoUrl', 'model', 'servicePhone', 'tenantName']);
    expect(body).toMatchObject({ tenantName: o.name, servicePhone: '+911234567890' });
    const text = JSON.stringify(body);
    for (const secret of [id, o.customer, o.site, 'Narmada', 'Indore', 'QRS-']) {
      expect(text).not.toContain(secret);
    }
    const logo = await fetch(body['logoUrl'] as string);
    expect(logo.status).toBe(200);
    expect(Buffer.from(await logo.arrayBuffer()).equals(png)).toBe(true);
    // Short-lived: at most 5 minutes (tests use a shorter time).
    const expires = Number(/X-Amz-Expires=(\d+)/.exec(body['logoUrl'] as string)?.[1]);
    expect(expires).toBeGreaterThan(0);
    expect(expires).toBeLessThanOrEqual(300);
  });

  it('rule 3: only for an active tenant', async () => {
    const o = await org();
    const label = await issue(o, await machine(o));
    await pools.platform.query(`UPDATE app.tenants SET status = 'suspended' WHERE id = $1`, [
      o.tenant,
    ]);
    expect((await card(tokenOf(label))).body['message']).toBe('This label is not in use');
  });
});

describe('M2-9 signed-in scans (rule 5)', () => {
  it('rule 5: staff open the machine; an engineer is told it is not assigned; another tenant gets not found', async () => {
    const o = await org();
    const id = await machine(o);
    const label = await issue(o, id);
    expect((await o.admin.call('GET', `/machines/by-qr/${tokenOf(label)}`)).body).toEqual({
      machineId: id,
    });
    const user = await newUser(pools);
    await addMember(pools, o.tenant, user, ['engineer']);
    const engineer = browser();
    await engineer.signIn(user.email, user.password);
    const assigned = await engineer.call('GET', `/machines/by-qr/${tokenOf(label)}`);
    expect(assigned.status).toBe(403);
    expect(assigned.body['message']).toBe("This machine isn't assigned to you");
    const other = await org();
    const foreign = await other.admin.call('GET', `/machines/by-qr/${tokenOf(label)}`);
    expect(foreign.status).toBe(404);
  });
});

describe('M2-9 failed tokens (rule 4)', () => {
  it('rule 4: unknown, revoked and other-tenant tokens get the same answer and count against the per-IP limit', async () => {
    const restore = await usePlatformSettings(pools, {
      resetRequestLimits: { perAccountPerHour: 3, perIpPerHour: 10 },
    });
    try {
      const o = await org();
      const id = await machine(o);
      const revoked = tokenOf(await issue(o, id));
      const live = tokenOf(await issue(o, id, 'Replaced for the test'));
      const strip = (b: Record<string, unknown>) => ({ ...b, requestId: undefined });
      // Every failure from one address: three kinds of unknown label, signed out ...
      const ip = '10.92.0.9';
      const answers = [
        await card('AAAAAAAAAAAAAAAAAAAAAA', ip),
        await card(revoked, ip),
        await card('not-a-token', ip),
      ];
      expect(answers.map((a) => a.status)).toEqual([404, 404, 404]);
      expect(new Set(answers.map((a) => JSON.stringify(strip(a.body)))).size).toBe(1);
      // ... and another tenant's label, signed in, from the same address.
      const other = await org(ip);
      expect((await other.admin.call('GET', `/machines/by-qr/${live}`)).status).toBe(404);
      for (let i = 0; i < 6; i += 1) await card(`unknown${String(i).padStart(15, '0')}`, ip);
      // Ten failures: even a working label is refused from this address, not from another.
      const limited = await card(live, ip);
      expect(limited.status).toBe(429);
      expect(limited.body['code']).toBe('RATE_LIMITED');
      expect((await card(live, '10.92.0.10')).status).toBe(200);
    } finally {
      await restore();
    }
  });
});

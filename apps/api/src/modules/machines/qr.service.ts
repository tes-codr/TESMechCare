import { createHash, randomBytes } from 'node:crypto';
import QRCode from 'qrcode';
import { machineInScope } from '../../common/access/machine-scope.js';
import { type CallerScope, callerScope, tenantAccess } from '../../common/access/scope.js';
import type { AccountLinksService } from '../../common/auth/account-links.service.js';
import type { AuditChange, AuditService } from '../../common/audit/audit.service.js';
import type { AuthServiceOptions, RequestAuth } from '../../common/auth/auth.service.js';
import type { Tx } from '../../common/db/prisma.js';
import { withTenant } from '../../common/db/transactions.js';
import { AppError } from '../../common/errors/app-error.js';
import type { CatalogueService } from '../catalogue/catalogue.service.js';
import { writeMachineEvent } from './machine-events.js';
import type { Actor } from './machines.service.js';

// QR labels (M2-9, FR-MCH-005, D-040, D-077; the owner's rules 1-7).
//
//  - A token is 16 random bytes, base64url: 22 characters. Only its SHA-256 is stored, and only
//    through qr_register and qr_remove, which write machine_qr_tokens and qr_lookup together under
//    a per-machine lock. Because only the hash is kept, a label can be printed only when its
//    token is issued or replaced.
//  - Replacing stops the old label at once, public and signed in. Retire and replace (M2-7)
//    revoke the token, so their labels read "This label is not in use".
//  - The public card (no session) shows the tenant's logo (a short-lived signed link) and name,
//    the model and the service phone; nothing about the customer, site, serial, Machine ID or
//    history; only for an active tenant and an approved machine. Unknown, revoked and other
//    tenants' tokens all get the same answer and count against the per-address limit for failed
//    tokens (shared with invitation and reset links).
//  - Signed in, the token's machine opens when it is this tenant's and in the caller's scope;
//    otherwise "This machine isn't assigned to you", or "not found" for another tenant's token.
//  - Labels are issued by staff (machines.manage, not distributors) for approved machines in
//    service. Issue, replace and remove are audited and on the timeline; removing needs a reason.

const TOKEN = /^[A-Za-z0-9_-]{22}$/;
export const LABEL_NOT_IN_USE = 'This label is not in use';
export const NOT_ASSIGNED = "This machine isn't assigned to you";

export const tokenHash = (token: string): Buffer => createHash('sha256').update(token).digest();

export function newToken(): { token: string; hash: Buffer; hint: string } {
  const token = randomBytes(16).toString('base64url');
  return { token, hash: tokenHash(token), hint: token.slice(-4) };
}

export interface Label {
  machineId: string;
  serial: string | null;
  url: string;
  hint: string;
  /** The QR symbol, error correction level M, as an SVG document. */
  svg: string;
  tenantName: string;
  model: string;
  servicePhone: string | null;
}

type Body = { reason?: string | undefined };

export class QrService {
  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
    private readonly catalogue: CatalogueService,
    private readonly links: AccountLinksService,
  ) {}

  private actor(auth: RequestAuth, requestId: string): Actor {
    return { tenantId: tenantAccess(auth).tenantId, userId: auth.userId, requestId };
  }

  private run<T>(auth: RequestAuth, fn: (tx: Tx, scope: CallerScope) => Promise<T>) {
    return withTenant(this.options.app, tenantAccess(auth).tenantId, async (tx) => {
      // qr_register records who issued the token (created_by).
      await tx.$executeRaw`SELECT set_config('app.user_id', ${auth.userId}, true)`;
      return fn(tx, await callerScope(tx, auth));
    });
  }

  private record(tx: Tx, actor: Actor, change: AuditChange) {
    return this.audit.record(tx, { ...actor, kind: 'user' }, change);
  }

  private async active(tx: Tx, machineId: string) {
    const rows = await tx.$queryRaw<{ hint: string; created_at: Date }[]>`
      SELECT hint, created_at FROM app.machine_qr_tokens
      WHERE machine_id = ${machineId}::uuid AND revoked_at IS NULL`;
    return rows[0];
  }

  /** The machine a label may be issued for, locked; otherwise why not. */
  private async labelTarget(tx: Tx, scope: CallerScope, id: string) {
    if (!(await machineInScope(tx, scope, id)))
      throw new AppError('NOT_FOUND', 'Machine not found');
    if (scope.distributorId !== null) {
      throw new AppError('PERMISSION_DENIED', 'Labels are issued by the manufacturer');
    }
    const rows = await tx.$queryRaw<
      {
        customer_id: string;
        model_id: string;
        serial_raw: string | null;
        approval_status: string;
        lifecycle_status: string;
      }[]
    >`SELECT customer_id::text AS customer_id, model_id::text AS model_id, serial_raw,
             approval_status, lifecycle_status
      FROM app.machines WHERE id = ${id}::uuid FOR UPDATE`;
    const m = rows[0];
    if (!m) throw new AppError('NOT_FOUND', 'Machine not found');
    if (m.approval_status !== 'approved') {
      throw new AppError('CONFLICT', 'Labels are issued once the machine is approved');
    }
    if (m.lifecycle_status === 'retired' || m.lifecycle_status === 'replaced') {
      throw new AppError(
        'CONFLICT',
        `This machine is ${m.lifecycle_status}; its label is not in use`,
      );
    }
    return m;
  }

  private async label(
    tx: Tx,
    machine: { id: string; model_id: string; serial_raw: string | null },
    token: string,
    hint: string,
  ): Promise<Label> {
    const tenant = await tx.$queryRaw<{ name: string; service_phone: string | null }[]>`
      SELECT name, service_phone FROM app.tenants WHERE id = app.app_tenant_id()`;
    const model = (await this.catalogue.modelNames(tx, [machine.model_id])).get(machine.model_id);
    const url = `${this.options.config.appOrigin}/q/${token}`;
    return {
      machineId: machine.id,
      serial: machine.serial_raw,
      url,
      hint,
      svg: await QRCode.toString(url, { type: 'svg', errorCorrectionLevel: 'M', margin: 0 }),
      tenantName: tenant[0]?.name ?? '',
      model: model?.model ?? '',
      servicePhone: tenant[0]?.service_phone ?? null,
    };
  }

  /** Issues or replaces the label in the caller's transaction (rule 1, 2, 7). */
  private async issueIn(tx: Tx, scope: CallerScope, actor: Actor, id: string, body: Body) {
    const m = await this.labelTarget(tx, scope, id);
    const before = await this.active(tx, id);
    const reason = body.reason?.trim() || null;
    if (before && reason === null) {
      throw new AppError('VALIDATION_FAILED', 'Say why the label is replaced', [
        { path: 'reason', message: 'Say why the label is replaced, such as "Label damaged"' },
      ]);
    }
    const { token, hash, hint } = newToken();
    await tx.$executeRaw`SELECT app.qr_register(${id}::uuid, ${hash}, ${hint}, ${reason})`;
    await this.record(tx, actor, {
      action: before ? 'machine_qr.replace' : 'machine_qr.issue',
      entityType: 'machine',
      entityId: id,
      ...(reason !== null && { reason }),
      // The hint only: the token is never stored or logged.
      before: before ? { hint: before.hint } : null,
      after: { hint },
    });
    await writeMachineEvent(
      tx,
      actor,
      { id, customerId: m.customer_id },
      before ? 'machine.qr_replaced' : 'machine.qr_issued',
      before ? `Label replaced (…${hint}): ${reason}` : `Label issued (…${hint})`,
    );
    return this.label(tx, { id, model_id: m.model_id, serial_raw: m.serial_raw }, token, hint);
  }

  // --- staff -----------------------------------------------------------------------------------

  status(auth: RequestAuth, id: string) {
    return this.run(auth, async (tx, scope) => {
      if (!(await machineInScope(tx, scope, id)))
        throw new AppError('NOT_FOUND', 'Machine not found');
      const label = await this.active(tx, id);
      return { label: label ? { hint: label.hint, issuedAt: label.created_at } : null };
    });
  }

  issue(auth: RequestAuth, id: string, body: Body, requestId: string) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, (tx, scope) => this.issueIn(tx, scope, actor, id, body));
  }

  /** Labels for many machines (an A4 sheet): those without a label get one; others are listed. */
  issueMany(auth: RequestAuth, ids: string[], requestId: string) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const labels: Label[] = [];
      const skipped: { machineId: string; why: string }[] = [];
      for (const id of ids) {
        if (await this.active(tx, id)) {
          skipped.push({ machineId: id, why: 'Already has a label; replace it from its page' });
          continue;
        }
        try {
          // A savepoint, so one refused machine does not undo the others.
          await tx.$executeRaw`SAVEPOINT label`;
          labels.push(await this.issueIn(tx, scope, actor, id, {}));
          await tx.$executeRaw`RELEASE SAVEPOINT label`;
        } catch (error) {
          await tx.$executeRaw`ROLLBACK TO SAVEPOINT label`;
          if (!(error instanceof AppError)) throw error;
          skipped.push({ machineId: id, why: error.message });
        }
      }
      return { labels, skipped };
    });
  }

  remove(auth: RequestAuth, id: string, reason: string, requestId: string) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const m = await this.labelTarget(tx, scope, id);
      const before = await this.active(tx, id);
      if (!before) throw new AppError('CONFLICT', 'This machine has no label');
      await tx.$executeRaw`SELECT app.qr_remove(${id}::uuid, ${reason})`;
      await this.record(tx, actor, {
        action: 'machine_qr.remove',
        entityType: 'machine',
        entityId: id,
        reason,
        before: { hint: before.hint },
        after: null,
      });
      await writeMachineEvent(
        tx,
        actor,
        { id, customerId: m.customer_id },
        'machine.qr_removed',
        `Label removed (…${before.hint}): ${reason}`,
      );
      return { removed: true };
    });
  }

  // --- scans -----------------------------------------------------------------------------------

  /** Signed-in scan (rule 5): the machine, if it is this tenant's and in the caller's scope. */
  async resolve(auth: RequestAuth, token: string, ip: string) {
    await this.links.checkTokenAllowance(ip);
    const found = TOKEN.test(token)
      ? await this.run(auth, async (tx, scope) => {
          const rows = await tx.$queryRaw<{ tenant_id: string; machine_id: string }[]>`
            SELECT tenant_id::text AS tenant_id, machine_id::text AS machine_id
            FROM app.qr_resolve(${tokenHash(token)})`;
          const row = rows[0];
          if (!row || row.tenant_id !== scope.tenantId) return null;
          return {
            machineId: row.machine_id,
            inScope: await machineInScope(tx, scope, row.machine_id),
          };
        })
      : null;
    if (found === null) {
      await this.links.recordFailedToken(ip);
      throw new AppError('NOT_FOUND', 'Label not found');
    }
    if (!found.inScope) throw new AppError('PERMISSION_DENIED', NOT_ASSIGNED);
    return { machineId: found.machineId };
  }

  /** Public card (rules 3, 4): one answer for every label that is not in use. */
  async publicCard(token: string, ip: string) {
    await this.links.checkTokenAllowance(ip);
    const rows = TOKEN.test(token)
      ? await this.options.app.$queryRaw<
          {
            tenant_name: string;
            service_phone: string | null;
            logo_storage_key: string | null;
            model_name: string;
          }[]
        >`SELECT tenant_name, service_phone, logo_storage_key, model_name
          FROM app.public_machine_card(${tokenHash(token)})`
      : [];
    const card = rows[0];
    if (!card) {
      await this.links.recordFailedToken(ip);
      throw new AppError('NOT_FOUND', LABEL_NOT_IN_USE);
    }
    const logo =
      card.logo_storage_key === null
        ? null
        : (await this.options.storage.downloadLink(card.logo_storage_key, 'logo', null, true)).url;
    return {
      tenantName: card.tenant_name,
      model: card.model_name,
      servicePhone: card.service_phone,
      logoUrl: logo,
    };
  }
}

import { createHash, randomBytes } from 'node:crypto';
import {
  type NewUpload,
  UPLOAD_TYPES,
  type UploadType,
  type attachmentPatchSchema,
  limitKind,
  type newAttachmentSchema,
} from '@machinecare/shared';
import { fileTypeFromBuffer } from 'file-type';
import type { z } from 'zod';
import { machineInScope } from '../access/machine-scope.js';
import { ENGINEER_ROLE, hasPermission } from '../access/permissions.js';
import { type CallerScope, callerScope, tenantAccess } from '../access/scope.js';
import type { AuditService } from '../audit/audit.service.js';
import type { AuthServiceOptions, RequestAuth } from '../auth/auth.service.js';
import type { Tx } from '../db/prisma.js';
import { withTenant } from '../db/transactions.js';
import { AppError } from '../errors/app-error.js';
import type { SettingsService } from '../settings/settings.service.js';
import type { SignedLink } from '../storage/object-storage.js';

// Files (M2-5, architecture 7.1 and 7.2, D-030, D-052, D-074). Upload in three steps, without
// the bytes passing through the API:
//  1 POST /files: the permission, the type (by declared type and extension) and the tenant's size
//    limit are checked; a `pending` row with a random key is made, and a signed PUT link for the
//    public file host is returned, valid for minutes and only for that key, type and size;
//  2 the browser PUTs the bytes to the file host (the reverse proxy passes only signed requests);
//  3 POST /files/{id}/complete: the API reads the object over the internal network, checks its
//    size and its content (magic bytes) against the declared type, stores its SHA-256 and marks it
//    `stored`. A mismatch removes the object. Storage calls never run inside a transaction.
// Before M5 every uploaded file is `not_scanned` ("Not scanned yet") and customers cannot open
// files (D-030). A download is a signed GET link after the scope check: documents are always
// downloaded, photos may be shown. Machine and model owners decide who sees an attachment: a
// model's documents need catalogue.view; a machine's need machines.view and the machine scope
// (M2-6, machine-scope.ts); a file not yet attached is seen only by the person who uploaded it.

const MB = 1024 * 1024;
const HEAD_BYTES = 4100;
export const NOT_SCANNED_LABEL = 'Not scanned yet';

interface FileRow {
  id: string;
  storage_key: string;
  original_filename: string;
  declared_mime: string;
  detected_mime: string | null;
  size: number;
  uploaded_by: string | null;
  upload_status: string;
  scan_status: string;
  quarantined_at: Date | null;
  deleted_at: Date | null;
}

function uploaderKind(scope: CallerScope): 'staff' | 'distributor' | 'engineer' {
  if (scope.kind === 'distributor') return 'distributor';
  return scope.roles.length > 0 && scope.roles.every((r) => r === ENGINEER_ROLE)
    ? 'engineer'
    : 'staff';
}

/** A customer user's session: no files before M5 step (d), D-030. */
function refuseCustomers(scope: CallerScope): void {
  if ((scope.kind as string) === 'customer') {
    throw new AppError('NOT_FOUND', 'File not found');
  }
}

function extensionOf(filename: string): string {
  const dot = filename.lastIndexOf('.');
  return dot < 0 ? '' : filename.slice(dot + 1).toLowerCase();
}

/** CSV has no magic bytes: plain UTF-8 text with no NUL byte counts as CSV. */
function looksLikeText(head: Buffer): boolean {
  if (head.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(
      head.length >= HEAD_BYTES ? head.subarray(0, HEAD_BYTES - 4) : head,
    );
    return true;
  } catch {
    return false;
  }
}

/** What a document is attached to. */
export interface AttachmentOwner {
  kind: 'model' | 'machine';
  id: string;
}
type OwnerCheck = (tx: Tx, scope: CallerScope) => Promise<unknown>;
const ENTITY_TYPE = { model: 'product_model', machine: 'machine' } as const;

const ownerColumns = (owner: AttachmentOwner) => ({
  modelId: owner.kind === 'model' ? owner.id : null,
  machineId: owner.kind === 'machine' ? owner.id : null,
});

const scanLabel = (scanStatus: string) =>
  scanStatus === 'not_scanned'
    ? NOT_SCANNED_LABEL
    : scanStatus === 'not_required'
      ? 'System generated'
      : scanStatus;

export class FilesService {
  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
    private readonly settings: SettingsService,
  ) {}

  private tx<T>(auth: RequestAuth, fn: (tx: Tx, scope: CallerScope) => Promise<T>): Promise<T> {
    return withTenant(this.options.app, tenantAccess(auth).tenantId, async (tx) =>
      fn(tx, await callerScope(tx, auth)),
    );
  }

  /** Step 1: a pending file and a signed upload link. A repeat of the same ID gets a new link. */
  async createUpload(
    auth: RequestAuth,
    input: NewUpload,
  ): Promise<{
    id: string;
    upload: SignedLink & { method: 'PUT'; headers: Record<string, string> };
  }> {
    const extensions: readonly string[] = UPLOAD_TYPES[input.contentType];
    if (!extensions.includes(extensionOf(input.filename))) {
      throw new AppError('VALIDATION_FAILED', 'The file name does not match its type', [
        {
          path: 'filename',
          message: `A ${input.contentType} file ends in .${extensions.join(' or .')}`,
        },
      ]);
    }
    const tenantId = tenantAccess(auth).tenantId;
    const key = await this.tx(auth, async (tx, scope) => {
      refuseCustomers(scope);
      const limits = (await this.settings.getTenantSettings(tx, tenantId)).settings.fileLimits;
      const limitMb = limits[limitKind(input.contentType)];
      if (input.size > limitMb * MB) {
        throw new AppError('VALIDATION_FAILED', `This file is larger than ${limitMb} MB`, [
          { path: 'size', message: `Files of this type may be at most ${limitMb} MB` },
        ]);
      }
      const existing = await tx.$queryRaw<FileRow[]>`
        SELECT id::text AS id, storage_key, upload_status, uploaded_by::text AS uploaded_by, declared_mime, size
        FROM app.files WHERE id = ${input.id}::uuid`;
      const found = existing[0];
      if (found) {
        if (
          found.uploaded_by !== auth.userId ||
          found.upload_status !== 'pending' ||
          found.declared_mime !== input.contentType ||
          Number(found.size) !== input.size
        ) {
          throw new AppError('CONFLICT', 'This upload was already used; choose the file again');
        }
        return found.storage_key;
      }
      const storageKey = `${tenantId}/${randomBytes(16).toString('hex')}`;
      await tx.$executeRaw`
        INSERT INTO app.files (id, tenant_id, storage_key, original_filename, declared_mime, size,
                               uploaded_by, uploader_kind, origin, created_by)
        VALUES (${input.id}::uuid, ${tenantId}::uuid, ${storageKey}, ${input.filename}, ${input.contentType},
                ${input.size}, ${auth.userId}::uuid, ${uploaderKind(scope)}, 'upload', ${auth.userId}::uuid)`;
      return storageKey;
    });
    const link = await this.options.storage.uploadLink(key, input.contentType, input.size);
    return {
      id: input.id,
      upload: { ...link, method: 'PUT', headers: { 'Content-Type': input.contentType } },
    };
  }

  /** Step 3: check what arrived, then mark the file stored. */
  async complete(auth: RequestAuth, id: string) {
    const row = await this.tx(auth, async (tx, scope) => {
      refuseCustomers(scope);
      const rows = await tx.$queryRaw<FileRow[]>`
        SELECT id::text AS id, storage_key, original_filename, declared_mime, detected_mime, size,
               uploaded_by::text AS uploaded_by, upload_status, scan_status, quarantined_at, deleted_at
        FROM app.files WHERE id = ${id}::uuid`;
      const file = rows[0];
      if (!file || file.uploaded_by !== auth.userId)
        throw new AppError('NOT_FOUND', 'File not found');
      return file;
    });
    if (row.upload_status === 'stored') return this.describe(row);
    // Outside any transaction: storage is a network call.
    const size = await this.options.storage.size(row.storage_key);
    if (size === undefined) {
      throw new AppError('CONFLICT', 'The file has not arrived yet. Upload it, then try again.');
    }
    const reject = async (message: string): Promise<never> => {
      await this.options.storage.remove(row.storage_key);
      throw new AppError('VALIDATION_FAILED', message, [{ path: 'file', message }]);
    };
    if (size !== Number(row.size))
      await reject('The file that arrived is not the size that was announced');
    const hash = createHash('sha256');
    const chunks: Buffer[] = [];
    let collected = 0;
    for await (const chunk of await this.options.storage.read(row.storage_key)) {
      hash.update(chunk);
      if (collected < HEAD_BYTES) {
        chunks.push(Buffer.from(chunk));
        collected += chunk.length;
      }
    }
    const head = Buffer.concat(chunks).subarray(0, HEAD_BYTES);
    const sniffed = await fileTypeFromBuffer(head);
    const declared = row.declared_mime as UploadType;
    const detected: string | undefined =
      declared === 'text/csv'
        ? sniffed === undefined && looksLikeText(head)
          ? 'text/csv'
          : sniffed?.mime
        : sniffed?.mime;
    if (detected !== declared && declared === 'text/csv') {
      // M2-10 rule 1: a CSV must be UTF-8 text, with or without a byte-order mark.
      await reject(
        'This file is not UTF-8 text. In your spreadsheet program choose "Save as" and the type "CSV UTF-8 (comma delimited)", then upload it again.',
      );
    }
    if (detected !== declared) {
      await reject(
        `This file is not a ${extensionOf(row.original_filename).toUpperCase()} file. Choose another file.`,
      );
    }
    const sha256 = hash.digest();
    const stored = await this.tx(auth, async (tx) => {
      const updated = await tx.$executeRaw`
        UPDATE app.files SET upload_status = 'stored', detected_mime = ${declared}, sha256 = ${sha256},
          updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid AND upload_status = 'pending'`;
      if (updated === 0) throw new AppError('CONFLICT', 'This file was already completed');
      return { ...row, upload_status: 'stored', detected_mime: declared };
    });
    return this.describe(stored);
  }

  /** A signed download link after the scope check (404 outside it). */
  async link(auth: RequestAuth, id: string) {
    const row = await this.tx(auth, async (tx, scope) => {
      refuseCustomers(scope);
      const rows = await tx.$queryRaw<
        (FileRow & { model_attached: boolean; machine_id: string | null })[]
      >`
        SELECT f.id::text AS id, f.storage_key, f.original_filename, f.declared_mime, f.detected_mime, f.size,
               f.uploaded_by::text AS uploaded_by, f.upload_status, f.scan_status, f.quarantined_at, f.deleted_at,
               EXISTS (SELECT 1 FROM app.attachments a
                       WHERE a.file_id = f.id AND a.model_id IS NOT NULL AND a.removed_at IS NULL) AS model_attached,
               (SELECT a.machine_id::text FROM app.attachments a
                WHERE a.file_id = f.id AND a.machine_id IS NOT NULL AND a.removed_at IS NULL LIMIT 1) AS machine_id
        FROM app.files f WHERE f.id = ${id}::uuid`;
      const file = rows[0];
      const machineVisible =
        file?.machine_id != null &&
        hasPermission(scope.roles, 'machines.view') &&
        (await machineInScope(tx, scope, file.machine_id));
      const visible =
        file !== undefined &&
        file.upload_status === 'stored' &&
        file.quarantined_at === null &&
        file.deleted_at === null &&
        ((file.model_attached && hasPermission(scope.roles, 'catalogue.view')) ||
          machineVisible ||
          file.uploaded_by === auth.userId);
      if (!visible) throw new AppError('NOT_FOUND', 'File not found');
      return file;
    });
    const type = row.detected_mime ?? row.declared_mime;
    const link = await this.options.storage.downloadLink(
      row.storage_key,
      row.original_filename,
      type,
      type.startsWith('image/'),
    );
    return { ...this.describe(row), download: link };
  }

  private describe(
    row: Pick<
      FileRow,
      | 'id'
      | 'original_filename'
      | 'declared_mime'
      | 'detected_mime'
      | 'size'
      | 'upload_status'
      | 'scan_status'
    >,
  ) {
    return {
      id: row.id,
      filename: row.original_filename,
      contentType: row.detected_mime ?? row.declared_mime,
      size: Number(row.size),
      uploadStatus: row.upload_status,
      scanStatus: row.scan_status,
      scanLabel: scanLabel(row.scan_status),
    };
  }

  // --- attachments: model documents (catalogue) and machine documents (M2-6) -----------------

  listModelAttachments(auth: RequestAuth, modelId: string) {
    return this.listAttachments(auth, { kind: 'model', id: modelId }, (tx) =>
      this.model(tx, modelId),
    );
  }

  attachToModel(
    auth: RequestAuth,
    modelId: string,
    input: z.infer<typeof newAttachmentSchema>,
    requestId: string,
  ) {
    return this.attach(auth, { kind: 'model', id: modelId }, input, requestId, {
      check: async (tx) => {
        await this.model(tx, modelId);
        return undefined;
      },
    });
  }

  updateModelAttachment(
    auth: RequestAuth,
    id: string,
    patch: z.infer<typeof attachmentPatchSchema>,
    requestId: string,
  ) {
    return this.updateAttachment(auth, 'model', id, patch, requestId, async () => undefined);
  }

  /** The documents of a model or machine; `check` applies the owner's scope first. */
  listAttachments(auth: RequestAuth, owner: AttachmentOwner, check: OwnerCheck) {
    return this.tx(auth, async (tx, scope) => {
      refuseCustomers(scope);
      await check(tx, scope);
      const { modelId, machineId } = ownerColumns(owner);
      const rows = await tx.$queryRaw<
        {
          id: string;
          file_id: string;
          category: string;
          title: string;
          version: number;
          created_at: Date;
          filename: string;
          content_type: string;
          size: number;
          scan_status: string;
          /** Stays visible to the next owner after a transfer (M2-7). */
          kept_after_transfer: boolean;
        }[]
      >`
        SELECT a.id::text AS id, a.file_id::text AS file_id, a.category, a.title, a.version, a.created_at,
               a.kept_after_transfer,
               f.original_filename AS filename, coalesce(f.detected_mime, f.declared_mime) AS content_type,
               f.size, f.scan_status
        FROM app.attachments a JOIN app.files f ON f.id = a.file_id
        WHERE a.removed_at IS NULL
          AND (${modelId}::uuid IS NULL OR a.model_id = ${modelId}::uuid)
          AND (${machineId}::uuid IS NULL OR a.machine_id = ${machineId}::uuid)
        ORDER BY a.created_at DESC, a.id`;
      return rows.map((r) => ({ ...r, size: Number(r.size), scanLabel: scanLabel(r.scan_status) }));
    });
  }

  /**
   * Attach a file the caller uploaded. `check` applies the owner's rules (scope, who may change
   * it) and may give the customer to store on the attachment (D-051); `added` runs afterwards in
   * the same transaction, for the owner's own records such as the machine timeline.
   */
  attach(
    auth: RequestAuth,
    owner: AttachmentOwner,
    input: z.infer<typeof newAttachmentSchema>,
    requestId: string,
    hooks: {
      check: (tx: Tx, scope: CallerScope) => Promise<{ customerId?: string } | undefined>;
      added?: (tx: Tx, attachment: { id: string; title: string }) => Promise<void>;
    },
  ) {
    return this.tx(auth, async (tx, scope) => {
      refuseCustomers(scope);
      const checked = await hooks.check(tx, scope);
      const existing = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM app.attachments WHERE id = ${input.id}::uuid`;
      if (existing[0]) return { id: input.id, created: false };
      const files = await tx.$queryRaw<
        { uploaded_by: string | null; upload_status: string; attached: boolean }[]
      >`
        SELECT f.uploaded_by::text AS uploaded_by, f.upload_status,
               EXISTS (SELECT 1 FROM app.attachments a WHERE a.file_id = f.id) AS attached
        FROM app.files f WHERE f.id = ${input.fileId}::uuid`;
      const file = files[0];
      if (!file || file.uploaded_by !== auth.userId)
        throw new AppError('NOT_FOUND', 'File not found');
      if (file.upload_status !== 'stored')
        throw new AppError('CONFLICT', 'The upload is not finished yet');
      if (file.attached) throw new AppError('CONFLICT', 'This file is already attached');
      const { modelId, machineId } = ownerColumns(owner);
      await tx.$executeRaw`
        INSERT INTO app.attachments (id, tenant_id, file_id, category, title, model_id, machine_id,
                                     customer_id, created_by)
        VALUES (${input.id}::uuid, ${tenantAccess(auth).tenantId}::uuid, ${input.fileId}::uuid, ${input.category},
                ${input.title}, ${modelId}::uuid, ${machineId}::uuid,
                ${checked?.customerId ?? null}::uuid, ${auth.userId}::uuid)`;
      await this.audit.record(
        tx,
        { tenantId: tenantAccess(auth).tenantId, userId: auth.userId, kind: 'user', requestId },
        {
          action: 'attachment.create',
          entityType: ENTITY_TYPE[owner.kind],
          entityId: owner.id,
          after: { title: input.title, category: input.category, file_id: input.fileId },
        },
      );
      await hooks.added?.(tx, { id: input.id, title: input.title });
      return { id: input.id, created: true };
    });
  }

  /** Rename, recategorise or remove a document of this kind of owner; `check` gets its owner ID. */
  updateAttachment(
    auth: RequestAuth,
    kind: AttachmentOwner['kind'],
    id: string,
    patch: z.infer<typeof attachmentPatchSchema>,
    requestId: string,
    check: (tx: Tx, scope: CallerScope, ownerId: string) => Promise<unknown>,
  ) {
    return this.tx(auth, async (tx, scope) => {
      refuseCustomers(scope);
      const rows = await tx.$queryRaw<
        {
          owner_id: string | null;
          title: string;
          category: string;
          removed_at: Date | null;
          version: number;
        }[]
      >`SELECT (CASE WHEN ${kind} = 'model' THEN model_id ELSE machine_id END)::text AS owner_id,
               title, category, removed_at, version
        FROM app.attachments WHERE id = ${id}::uuid FOR UPDATE`;
      const row = rows[0];
      if (!row || row.owner_id === null || row.removed_at !== null)
        throw new AppError('NOT_FOUND', 'Document not found');
      await check(tx, scope, row.owner_id);
      if (row.version !== patch.version) {
        throw new AppError('VERSION_CONFLICT', 'This document was changed by someone else', {
          currentVersion: row.version,
        });
      }
      const next = { title: patch.title ?? row.title, category: patch.category ?? row.category };
      await tx.$executeRaw`
        UPDATE app.attachments SET title = ${next.title}, category = ${next.category},
          removed_at = ${patch.removed ? new Date() : null}::timestamptz, updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      await this.audit.record(
        tx,
        { tenantId: tenantAccess(auth).tenantId, userId: auth.userId, kind: 'user', requestId },
        {
          action: patch.removed ? 'attachment.remove' : 'attachment.update',
          entityType: ENTITY_TYPE[kind],
          entityId: row.owner_id,
          before: { title: row.title, category: row.category },
          after: { ...next, removed: patch.removed === true },
        },
      );
      return { id, version: row.version + 1 };
    });
  }

  private async model(tx: Tx, modelId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM app.product_models WHERE id = ${modelId}::uuid`;
    if (!rows[0]) throw new AppError('NOT_FOUND', 'Model not found');
  }
}

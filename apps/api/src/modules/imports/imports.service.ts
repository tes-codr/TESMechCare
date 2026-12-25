import type { ImportKind } from '@machinecare/shared';
import { hasPermission } from '../../common/access/permissions.js';
import {
  type CallerScope,
  callerScope,
  scopeOfUser,
  tenantAccess,
} from '../../common/access/scope.js';
import type { AuditService } from '../../common/audit/audit.service.js';
import type { AuthServiceOptions, RequestAuth } from '../../common/auth/auth.service.js';
import type { DbClient, Tx } from '../../common/db/prisma.js';
import { withTenant } from '../../common/db/transactions.js';
import { AppError } from '../../common/errors/app-error.js';
import type { ObjectStorage } from '../../common/storage/object-storage.js';
import type { Actor } from '../machines/machines.service.js';
import {
  type CsvRow,
  ImportFileError,
  csvLine,
  decodeCsv,
  parseCsv,
  safeCell,
} from './csv-file.js';
import type { ImportPlanner, RowError } from './import-planner.js';

// Imports (M2-10, plan section 4; the owner's rules 1-6).
//
//  - Start: the person uploads the CSV (M2-5), then POST /imports/{kind} with its file ID. A
//    `validating` batch is made and queued; the worker's dry run (runDryRun) reads the file,
//    plans every row and writes only the batch (counts, warnings) and its row errors, then the
//    batch is `dry_run_ready`. A file that cannot be read makes the batch `failed`.
//  - Commit: only from `dry_run_ready` with no errors (also a database CHECK), once: the batch row
//    is locked, the file is read and planned again in the same transaction, and its writes made;
//    a second commit gets 409. If the plan now finds errors, nothing is written and the batch is
//    `failed` with them.
//  - A batch is seen by the person who started it, and by staff who may change that kind of
//    record. Distributor users import only into their own scope (the planner checks every row).

interface BatchRow {
  id: string;
  kind: ImportKind;
  file_id: string;
  status: string;
  row_count: number;
  error_count: number;
  summary: { create?: number; update?: number; unchanged?: number; warnings?: string[] };
  committed_at: Date | null;
  failed_reason: string | null;
  created_by: string | null;
  created_at: Date;
  version: number;
}

/**
 * The dry run's planning and the commit run in one transaction each (rule 2); 5,000 rows take
 * longer than Prisma's 5-second default (found by the M2-12 trial), so they get 10 minutes.
 */
const BATCH = { timeoutMs: 600_000 };

async function readBatch(tx: Tx, id: string, lock = false): Promise<BatchRow | undefined> {
  // The row lock makes a second commit wait, then see the batch committed.
  if (lock)
    await tx.$executeRaw`SELECT 1 FROM app.import_batches WHERE id = ${id}::uuid FOR UPDATE`;
  const rows = await tx.$queryRaw<BatchRow[]>`
    SELECT id::text AS id, kind, file_id::text AS file_id, status, row_count, error_count, summary,
           committed_at, failed_reason, created_by::text AS created_by, created_at, version
    FROM app.import_batches WHERE id = ${id}::uuid`;
  return rows[0];
}

async function readFile(tx: Tx, storage: ObjectStorage, fileId: string): Promise<Buffer> {
  const files = await tx.$queryRaw<{ storage_key: string }[]>`
    SELECT storage_key FROM app.files WHERE id = ${fileId}::uuid`;
  const key = files[0]?.storage_key;
  if (!key) throw new ImportFileError('The uploaded file is missing.');
  const chunks: Buffer[] = [];
  for await (const chunk of await storage.read(key)) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

async function dateFormat(tx: Tx): Promise<string> {
  const rows = await tx.$queryRaw<{ date_format: string }[]>`
    SELECT date_format FROM app.tenants WHERE id = app.app_tenant_id()`;
  return rows[0]?.date_format ?? 'DD-MM-YYYY';
}

async function writeErrors(tx: Tx, tenantId: string, batchId: string, errors: RowError[]) {
  for (const e of errors) {
    await tx.$executeRaw`
      INSERT INTO app.import_row_errors (tenant_id, batch_id, row_number, field, code, message)
      VALUES (${tenantId}::uuid, ${batchId}::uuid, ${e.row}, ${e.field}, ${e.code}, ${e.message.slice(0, 500)})`;
  }
}

/**
 * The dry run (worker). Safe to run twice: only a `validating` batch is processed, under its row
 * lock, and its status changes in the same transaction as its errors.
 */
export async function runDryRun(
  app: DbClient,
  storage: ObjectStorage,
  planner: ImportPlanner,
  tenantId: string,
  batchId: string,
): Promise<void> {
  const batch = await withTenant(app, tenantId, (tx) => readBatch(tx, batchId));
  if (!batch || batch.status !== 'validating') return;
  let file: { header: string[]; rows: CsvRow[] } | undefined;
  let failure: string | undefined;
  try {
    // Outside any transaction: storage is a network call.
    const bytes = await withTenant(app, tenantId, (tx) => readFile(tx, storage, batch.file_id));
    file = parseCsv(decodeCsv(bytes));
  } catch (error) {
    if (!(error instanceof ImportFileError)) throw error;
    failure = error.message;
  }
  await withTenant(
    app,
    tenantId,
    async (tx) => {
      const locked = await readBatch(tx, batchId, true);
      if (!locked || locked.status !== 'validating') return;
      if (failure !== undefined || !file) {
        await tx.$executeRaw`
        UPDATE app.import_batches SET status = 'failed', failed_reason = ${failure ?? 'The file could not be read'},
          updated_at = now(), version = version + 1
        WHERE id = ${batchId}::uuid`;
        return;
      }
      const scope = locked.created_by
        ? await scopeOfUser(tx, tenantId, locked.created_by)
        : undefined;
      if (!scope) {
        await tx.$executeRaw`
        UPDATE app.import_batches SET status = 'failed',
          failed_reason = 'The person who started the import no longer has access',
          updated_at = now(), version = version + 1
        WHERE id = ${batchId}::uuid`;
        return;
      }
      const plan = await planner.plan(tx, scope, locked.kind, file, await dateFormat(tx));
      await writeErrors(tx, tenantId, batchId, plan.errors);
      await tx.$executeRaw`
      UPDATE app.import_batches SET status = 'dry_run_ready', row_count = ${file.rows.length},
        error_count = ${plan.errors.length},
        summary = ${JSON.stringify({ ...plan.counts, warnings: plan.warnings })}::jsonb,
        updated_at = now(), version = version + 1
      WHERE id = ${batchId}::uuid`;
    },
    BATCH,
  );
}

export class ImportsService {
  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
    private readonly planner: ImportPlanner,
  ) {}

  private actor(auth: RequestAuth, requestId: string): Actor {
    return { tenantId: tenantAccess(auth).tenantId, userId: auth.userId, requestId };
  }

  private run<T>(
    auth: RequestAuth,
    fn: (tx: Tx, scope: CallerScope) => Promise<T>,
    options?: { timeoutMs: number },
  ) {
    return withTenant(
      this.options.app,
      tenantAccess(auth).tenantId,
      async (tx) => fn(tx, await callerScope(tx, auth)),
      options,
    );
  }

  /** The batch, if the caller may see it: their own, or any for staff (404 otherwise). */
  private async visible(tx: Tx, scope: CallerScope, userId: string, id: string, lock = false) {
    const batch = await readBatch(tx, id, lock);
    if (!batch || (scope.distributorId !== null && batch.created_by !== userId)) {
      throw new AppError('NOT_FOUND', 'Import not found');
    }
    return batch;
  }

  start(
    auth: RequestAuth,
    kind: ImportKind,
    input: { id: string; fileId: string },
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx) => {
      const existing = await readBatch(tx, input.id);
      if (existing) {
        if (existing.file_id !== input.fileId || existing.created_by !== auth.userId) {
          throw new AppError('CONFLICT', 'Another import already has this ID; start again');
        }
        return { id: input.id, created: false, status: existing.status };
      }
      const files = await tx.$queryRaw<
        { uploaded_by: string | null; upload_status: string; detected_mime: string | null }[]
      >`SELECT uploaded_by::text AS uploaded_by, upload_status, detected_mime FROM app.files
        WHERE id = ${input.fileId}::uuid`;
      const file = files[0];
      if (!file || file.uploaded_by !== auth.userId)
        throw new AppError('NOT_FOUND', 'File not found');
      if (file.upload_status !== 'stored' || file.detected_mime !== 'text/csv') {
        throw new AppError('VALIDATION_FAILED', 'Upload a CSV file first', [
          { path: 'fileId', message: 'Upload a CSV file first' },
        ]);
      }
      await tx.$executeRaw`
        INSERT INTO app.import_batches (id, tenant_id, kind, file_id, created_by)
        VALUES (${input.id}::uuid, ${actor.tenantId}::uuid, ${kind}, ${input.fileId}::uuid, ${actor.userId}::uuid)`;
      await this.audit.record(
        tx,
        { ...actor, kind: 'user' },
        {
          action: 'import.start',
          entityType: 'import_batch',
          entityId: input.id,
          after: { kind, file_id: input.fileId },
        },
      );
      return { id: input.id, created: true, status: 'validating' };
    }).then(async (result) => {
      // After the commit: the worker picks the batch up.
      if (result.created) await this.options.enqueueImport?.(actor.tenantId, input.id);
      return result;
    });
  }

  get(auth: RequestAuth, id: string) {
    return this.run(auth, async (tx, scope) => {
      const batch = await this.visible(tx, scope, auth.userId, id);
      const errors = await tx.$queryRaw<
        { row_number: number; field: string | null; code: string; message: string }[]
      >`SELECT row_number, field, code, message FROM app.import_row_errors
        WHERE batch_id = ${id}::uuid ORDER BY row_number, id LIMIT 500`;
      return {
        id: batch.id,
        kind: batch.kind,
        status: batch.status,
        rowCount: batch.row_count,
        errorCount: batch.error_count,
        counts: {
          create: batch.summary.create ?? 0,
          update: batch.summary.update ?? 0,
          unchanged: batch.summary.unchanged ?? 0,
        },
        warnings: batch.summary.warnings ?? [],
        failedReason: batch.failed_reason,
        committedAt: batch.committed_at,
        version: batch.version,
        errors: errors.map((e) => ({
          row: e.row_number,
          field: e.field,
          code: e.code,
          message: e.message,
        })),
      };
    });
  }

  /** The errors as CSV, each next to the row's values as written in the file. */
  async errorsCsv(auth: RequestAuth, id: string): Promise<string> {
    const { batch, errors } = await this.run(auth, async (tx, scope) => ({
      batch: await this.visible(tx, scope, auth.userId, id),
      errors: await tx.$queryRaw<
        { row_number: number; field: string | null; code: string; message: string }[]
      >`SELECT row_number, field, code, message FROM app.import_row_errors
        WHERE batch_id = ${id}::uuid ORDER BY row_number, id`,
    }));
    const bytes = await withTenant(this.options.app, tenantAccess(auth).tenantId, (tx) =>
      readFile(tx, this.options.storage, batch.file_id),
    );
    let header: string[] = [];
    const byRow = new Map<number, string[]>();
    try {
      const file = parseCsv(decodeCsv(bytes));
      header = file.header;
      for (const r of file.rows) byRow.set(r.number, r.raw);
    } catch {
      // The errors alone, when the file itself cannot be read.
    }
    const lines = [csvLine(['row', 'column', 'error', 'message', ...header])];
    for (const e of errors) {
      lines.push(
        csvLine(
          [
            String(e.row_number),
            e.field ?? '',
            e.code,
            e.message,
            ...(byRow.get(e.row_number) ?? []),
          ].map(safeCell),
        ),
      );
    }
    return `${lines.join('\r\n')}\r\n`;
  }

  /** Commit once, after planning again in the same transaction (rule 2). */
  async commit(auth: RequestAuth, id: string, version: number, requestId: string) {
    const actor = this.actor(auth, requestId);
    const tenantId = actor.tenantId;
    const batch = await this.run(auth, async (tx, scope) => {
      const found = await this.visible(tx, scope, auth.userId, id);
      // The same permission as starting this kind of import.
      const needed = found.kind === 'customers' ? 'customers.manage' : 'machines.manage';
      if (!hasPermission(scope.roles, needed)) {
        throw new AppError('PERMISSION_DENIED', 'You do not have permission to do this');
      }
      return found;
    });
    if (batch.status !== 'dry_run_ready') {
      throw new AppError(
        'CONFLICT',
        'This import is not ready to commit, or was already committed',
      );
    }
    if (batch.error_count > 0) {
      throw new AppError('CONFLICT', 'Fix the errors in the file and import it again');
    }
    const bytes = await withTenant(this.options.app, tenantId, (tx) =>
      readFile(tx, this.options.storage, batch.file_id),
    );
    const file = parseCsv(decodeCsv(bytes));
    let found: RowError[] = [];
    try {
      return await this.run(
        auth,
        async (tx, scope) => {
          const locked = await this.visible(tx, scope, auth.userId, id, true);
          if (locked.status !== 'dry_run_ready') {
            throw new AppError('CONFLICT', 'This import was already committed');
          }
          if (locked.version !== version) {
            throw new AppError('VERSION_CONFLICT', 'This import was changed by someone else', {
              currentVersion: locked.version,
            });
          }
          const plan = await this.planner.plan(tx, scope, locked.kind, file, await dateFormat(tx));
          if (plan.errors.length > 0) {
            found = plan.errors;
            throw new AppError(
              'CONFLICT',
              'The records changed since the dry run; nothing was imported',
            );
          }
          for (const write of plan.writes) await write(tx, actor);
          await tx.$executeRaw`
          UPDATE app.import_batches SET status = 'committed', committed_at = now(),
            summary = ${JSON.stringify({ ...plan.counts, warnings: plan.warnings })}::jsonb,
            updated_at = now(), version = version + 1
          WHERE id = ${id}::uuid`;
          await this.audit.record(
            tx,
            { ...actor, kind: 'user' },
            {
              action: 'import.commit',
              entityType: 'import_batch',
              entityId: id,
              after: { kind: locked.kind, ...plan.counts },
            },
          );
          return { id, status: 'committed', counts: plan.counts };
        },
        BATCH,
      );
    } catch (error) {
      if (found.length > 0) {
        await withTenant(this.options.app, tenantId, async (tx) => {
          await writeErrors(tx, tenantId, id, found);
          await tx.$executeRaw`
            UPDATE app.import_batches SET status = 'failed', error_count = ${found.length},
              failed_reason = 'The records changed after the dry run; nothing was imported. Import the file again.',
              updated_at = now(), version = version + 1
            WHERE id = ${id}::uuid AND status = 'dry_run_ready'`;
        });
      }
      throw error;
    }
  }
}

import { OPERATING_HOURS } from '@machinecare/shared';
import type {
  componentPatchSchema,
  manufacturerPatchSchema,
  modelPatchSchema,
  newComponentSchema,
  newManufacturerSchema,
  newModelSchema,
  newReadingParameterSchema,
  readingParameterPatchSchema,
} from '@machinecare/shared';
import type { z } from 'zod';
import type { AuditChange, AuditService } from '../../common/audit/audit.service.js';
import type { AuthServiceOptions, RequestAuth } from '../../common/auth/auth.service.js';
import { isUniqueViolation } from '../../common/db/errors.js';
import type { Tx } from '../../common/db/prisma.js';
import { withTenant } from '../../common/db/transactions.js';
import { AppError } from '../../common/errors/app-error.js';

// The catalogue of a tenant (M2-3, FR-MCH-002, FR-MCH-004 V1 part, OD-15, D-057): manufacturers
// (one own brand, made from the tenant name), product models with a flat component list, and
// reading parameters. Viewing needs catalogue.view, changes catalogue.manage (tenant admin);
// the endpoints check both. Nothing is deleted: records are made inactive, and an inactive
// model keeps its machines. A model's manufacturer and a parameter's code never change, because
// machines and readings refer to them. Every change is audited. New records use an ID sent by
// the browser, so a repeated request adds nothing.

type Actor = { tenantId: string; userId: string; requestId: string };

function actorOf(auth: RequestAuth, requestId: string): Actor {
  if (auth.access?.kind !== 'tenant') {
    throw new AppError('TENANT_NOT_CHOSEN', 'Choose an organisation first');
  }
  return { tenantId: auth.access.tenantId, userId: auth.userId, requestId };
}

function checkVersion(current: number | undefined, expected: number, what: string): void {
  if (current === undefined) throw new AppError('NOT_FOUND', `${what} not found`);
  if (current !== expected) {
    throw new AppError(
      'VERSION_CONFLICT',
      `This ${what.toLowerCase()} was changed by someone else`,
      {
        currentVersion: current,
      },
    );
  }
}

/** A unique index the person can fix by choosing another name or code. */
const DUPLICATES: [string, string][] = [
  ['manufacturers_tenant_id_name_key', 'A manufacturer with this name already exists'],
  ['product_models_name', 'This manufacturer already has a model with this name'],
  ['components_tenant_id_model_id_name_key', 'This model already has a component with this name'],
  ['reading_parameters_code', 'A reading parameter with this code already exists'],
];

function duplicate(error: unknown): never {
  for (const [constraint, message] of DUPLICATES) {
    if (isUniqueViolation(error, constraint)) throw new AppError('CONFLICT', message);
  }
  throw error;
}

export interface ModelRow {
  id: string;
  manufacturer_id: string;
  manufacturer_name: string;
  family: string | null;
  model: string;
  variant: string | null;
  active: boolean;
  version: number;
  machines: number;
}

export class CatalogueService {
  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
  ) {}

  private async run<T>(actor: Actor, fn: (tx: Tx) => Promise<T>): Promise<T> {
    try {
      return await withTenant(this.options.app, actor.tenantId, fn);
    } catch (error) {
      return duplicate(error);
    }
  }

  private record(tx: Tx, actor: Actor, change: AuditChange) {
    return this.audit.record(tx, { ...actor, kind: 'user' }, change);
  }

  // --- for other modules (machines), inside their transaction ---------------------------------

  /** The model with its manufacturer; NOT_FOUND if there is no such model. */
  async modelForMachine(
    tx: Tx,
    modelId: string,
  ): Promise<{ manufacturerId: string; active: boolean }> {
    const rows = await tx.$queryRaw<{ manufacturer_id: string; active: boolean }[]>`
      SELECT manufacturer_id::text AS manufacturer_id, active FROM app.product_models
      WHERE id = ${modelId}::uuid`;
    const row = rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Model not found');
    return { manufacturerId: row.manufacturer_id, active: row.active };
  }

  /** NOT_FOUND unless the component belongs to the model. */
  async checkComponentOfModel(tx: Tx, componentId: string, modelId: string): Promise<void> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM app.components
      WHERE id = ${componentId}::uuid AND model_id = ${modelId}::uuid`;
    if (!rows[0]) throw new AppError('NOT_FOUND', 'This component is not part of the model');
  }

  /** Model and manufacturer names, by model ID. */
  async modelNames(tx: Tx, modelIds: string[]) {
    const rows = await tx.$queryRaw<
      { id: string; model: string; variant: string | null; manufacturer: string }[]
    >`
      SELECT p.id::text AS id, p.model, p.variant, m.name AS manufacturer
      FROM app.product_models p JOIN app.manufacturers m ON m.id = p.manufacturer_id
      WHERE p.id = ANY(${modelIds}::uuid[])`;
    return new Map(
      rows.map((r) => [
        r.id,
        { model: r.variant ? `${r.model} ${r.variant}` : r.model, manufacturer: r.manufacturer },
      ]),
    );
  }

  /** A reading parameter as readings need it (M2-8); NOT_FOUND if there is none. */
  async parameterForReading(
    tx: Tx,
    parameterId: string,
  ): Promise<{
    name: string;
    unit: string;
    increasing: boolean;
    modelId: string | null;
    active: boolean;
  }> {
    const rows = await tx.$queryRaw<
      {
        name: string;
        unit: string;
        increasing: boolean;
        model_id: string | null;
        active: boolean;
      }[]
    >`
      SELECT name, unit, increasing, model_id::text AS model_id, active FROM app.reading_parameters
      WHERE id = ${parameterId}::uuid`;
    const row = rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Reading parameter not found');
    return {
      name: row.name,
      unit: row.unit,
      increasing: row.increasing,
      modelId: row.model_id,
      active: row.active,
    };
  }

  /** Reading parameter names and units, by ID. */
  async parameterNames(tx: Tx, ids: string[]) {
    const rows = await tx.$queryRaw<{ id: string; name: string; unit: string }[]>`
      SELECT id::text AS id, name, unit FROM app.reading_parameters WHERE id = ANY(${ids}::uuid[])`;
    return new Map(rows.map((r) => [r.id, { name: r.name, unit: r.unit }]));
  }

  /** The manufacturer named in an import row, or the own brand when none is named (M2-10). */
  async importManufacturer(tx: Tx, name: string | null): Promise<string | undefined> {
    const rows = name
      ? await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM app.manufacturers WHERE lower(name) = lower(${name}) AND active`
      : await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM app.manufacturers WHERE is_own_brand`;
    return rows[0]?.id;
  }

  /** Active models of the manufacturer with this name and variant (M2-10). */
  async importModels(
    tx: Tx,
    manufacturerId: string,
    model: string,
    variant: string | null,
  ): Promise<string[]> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM app.product_models
      WHERE manufacturer_id = ${manufacturerId}::uuid AND active AND lower(model) = lower(${model})
        AND (${variant}::text IS NULL OR lower(variant) = lower(${variant}))`;
    return rows.map((r) => r.id);
  }

  /** The tenant-wide operating-hours parameter (every tenant has it, D-057). */
  async operatingHours(tx: Tx): Promise<{ id: string; unit: string } | undefined> {
    const rows = await tx.$queryRaw<{ id: string; unit: string }[]>`
      SELECT id::text AS id, unit FROM app.reading_parameters
      WHERE code = ${OPERATING_HOURS} AND model_id IS NULL AND active`;
    return rows[0];
  }

  /** Models whose name, variant, family or manufacturer contains the text (machine search). */
  async matchingModelIds(tx: Tx, search: string): Promise<string[]> {
    const pattern = `%${search.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT p.id::text AS id FROM app.product_models p JOIN app.manufacturers m ON m.id = p.manufacturer_id
      WHERE p.model ILIKE ${pattern} OR p.variant ILIKE ${pattern} OR p.family ILIKE ${pattern}
         OR m.name ILIKE ${pattern} LIMIT 500`;
    return rows.map((r) => r.id);
  }

  // --- manufacturers --------------------------------------------------------------------------

  listManufacturers(auth: RequestAuth) {
    return this.run(
      actorOf(auth, ''),
      (tx) =>
        tx.$queryRaw<
          {
            id: string;
            name: string;
            is_own_brand: boolean;
            active: boolean;
            version: number;
            models: number;
          }[]
        >`
        SELECT m.id::text AS id, m.name, m.is_own_brand, m.active, m.version,
               (SELECT count(*)::int FROM app.product_models p WHERE p.manufacturer_id = m.id) AS models
        FROM app.manufacturers m ORDER BY m.is_own_brand DESC, m.name, m.id`,
    );
  }

  createManufacturer(
    auth: RequestAuth,
    input: z.infer<typeof newManufacturerSchema>,
    requestId: string,
  ) {
    const actor = actorOf(auth, requestId);
    return this.run(actor, async (tx) => {
      const inserted = await tx.$executeRaw`
        INSERT INTO app.manufacturers (id, tenant_id, name, created_by)
        VALUES (${input.id}::uuid, ${actor.tenantId}::uuid, ${input.name}, ${actor.userId}::uuid)
        ON CONFLICT (id) DO NOTHING`;
      if (inserted === 0) return { id: input.id, created: false };
      await this.record(tx, actor, {
        action: 'manufacturer.create',
        entityType: 'manufacturer',
        entityId: input.id,
        after: { name: input.name },
      });
      return { id: input.id, created: true };
    });
  }

  updateManufacturer(
    auth: RequestAuth,
    id: string,
    patch: z.infer<typeof manufacturerPatchSchema>,
    requestId: string,
  ) {
    const actor = actorOf(auth, requestId);
    return this.run(actor, async (tx) => {
      const rows = await tx.$queryRaw<
        { name: string; active: boolean; is_own_brand: boolean; version: number }[]
      >`
        SELECT name, active, is_own_brand, version FROM app.manufacturers WHERE id = ${id}::uuid FOR UPDATE`;
      const row = rows[0];
      checkVersion(row?.version, patch.version, 'Manufacturer');
      if (!row) throw new AppError('NOT_FOUND', 'Manufacturer not found');
      if (row.is_own_brand && patch.active === false) {
        throw new AppError('CONFLICT', 'Your own brand cannot be made inactive');
      }
      const next = { name: patch.name ?? row.name, active: patch.active ?? row.active };
      await tx.$executeRaw`
        UPDATE app.manufacturers SET name = ${next.name}, active = ${next.active}, updated_at = now(),
          version = version + 1 WHERE id = ${id}::uuid`;
      await this.record(tx, actor, {
        action: 'manufacturer.update',
        entityType: 'manufacturer',
        entityId: id,
        before: { name: row.name, active: row.active },
        after: next,
      });
      return { id, ...next, version: row.version + 1 };
    });
  }

  // --- models and components ------------------------------------------------------------------

  listModels(auth: RequestAuth, manufacturerId: string | undefined, includeInactive: boolean) {
    return this.run(
      actorOf(auth, ''),
      (tx) =>
        tx.$queryRaw<ModelRow[]>`
        SELECT p.id::text AS id, p.manufacturer_id::text AS manufacturer_id, m.name AS manufacturer_name,
               p.family, p.model, p.variant, p.active, p.version,
               (SELECT count(*)::int FROM app.machines x WHERE x.model_id = p.id) AS machines
        FROM app.product_models p JOIN app.manufacturers m ON m.id = p.manufacturer_id
        WHERE (${manufacturerId ?? null}::uuid IS NULL OR p.manufacturer_id = ${manufacturerId ?? null}::uuid)
          AND (${includeInactive} OR p.active)
        ORDER BY m.is_own_brand DESC, m.name, p.family NULLS FIRST, p.model, p.variant NULLS FIRST`,
    );
  }

  getModel(auth: RequestAuth, id: string) {
    return this.run(actorOf(auth, ''), async (tx) => {
      const rows = await tx.$queryRaw<ModelRow[]>`
        SELECT p.id::text AS id, p.manufacturer_id::text AS manufacturer_id, m.name AS manufacturer_name,
               p.family, p.model, p.variant, p.active, p.version,
               (SELECT count(*)::int FROM app.machines x WHERE x.model_id = p.id) AS machines
        FROM app.product_models p JOIN app.manufacturers m ON m.id = p.manufacturer_id
        WHERE p.id = ${id}::uuid`;
      if (!rows[0]) throw new AppError('NOT_FOUND', 'Model not found');
      const components = await tx.$queryRaw<
        { id: string; name: string; active: boolean; version: number }[]
      >`
        SELECT id::text AS id, name, active, version FROM app.components
        WHERE model_id = ${id}::uuid ORDER BY name, id`;
      return { ...rows[0], components };
    });
  }

  createModel(auth: RequestAuth, input: z.infer<typeof newModelSchema>, requestId: string) {
    const actor = actorOf(auth, requestId);
    return this.run(actor, async (tx) => {
      const maker = await tx.$queryRaw<{ active: boolean }[]>`
        SELECT active FROM app.manufacturers WHERE id = ${input.manufacturerId}::uuid`;
      if (!maker[0]) throw new AppError('NOT_FOUND', 'Manufacturer not found');
      if (!maker[0].active) {
        throw new AppError('CONFLICT', 'This manufacturer is inactive. Make it active first.');
      }
      const inserted = await tx.$executeRaw`
        INSERT INTO app.product_models (id, tenant_id, manufacturer_id, family, model, variant, created_by)
        VALUES (${input.id}::uuid, ${actor.tenantId}::uuid, ${input.manufacturerId}::uuid,
                ${input.family ?? null}, ${input.model}, ${input.variant ?? null}, ${actor.userId}::uuid)
        ON CONFLICT (id) DO NOTHING`;
      if (inserted === 0) return { id: input.id, created: false };
      await this.record(tx, actor, {
        action: 'product_model.create',
        entityType: 'product_model',
        entityId: input.id,
        after: {
          manufacturer_id: input.manufacturerId,
          family: input.family ?? null,
          model: input.model,
          variant: input.variant ?? null,
        },
      });
      return { id: input.id, created: true };
    });
  }

  /** Making a model inactive only stops new machines using it; its machines stay as they are. */
  updateModel(
    auth: RequestAuth,
    id: string,
    patch: z.infer<typeof modelPatchSchema>,
    requestId: string,
  ) {
    const actor = actorOf(auth, requestId);
    return this.run(actor, async (tx) => {
      const rows = await tx.$queryRaw<
        {
          family: string | null;
          model: string;
          variant: string | null;
          active: boolean;
          version: number;
        }[]
      >`SELECT family, model, variant, active, version FROM app.product_models WHERE id = ${id}::uuid FOR UPDATE`;
      const row = rows[0];
      checkVersion(row?.version, patch.version, 'Model');
      if (!row) throw new AppError('NOT_FOUND', 'Model not found');
      const next = {
        family: patch.family === undefined ? row.family : patch.family,
        model: patch.model ?? row.model,
        variant: patch.variant === undefined ? row.variant : patch.variant,
        active: patch.active ?? row.active,
      };
      await tx.$executeRaw`
        UPDATE app.product_models SET family = ${next.family}, model = ${next.model},
          variant = ${next.variant}, active = ${next.active}, updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      await this.record(tx, actor, {
        action: 'product_model.update',
        entityType: 'product_model',
        entityId: id,
        before: { family: row.family, model: row.model, variant: row.variant, active: row.active },
        after: next,
      });
      return { id, ...next, version: row.version + 1 };
    });
  }

  createComponent(
    auth: RequestAuth,
    modelId: string,
    input: z.infer<typeof newComponentSchema>,
    requestId: string,
  ) {
    const actor = actorOf(auth, requestId);
    return this.run(actor, async (tx) => {
      const model = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM app.product_models WHERE id = ${modelId}::uuid`;
      if (!model[0]) throw new AppError('NOT_FOUND', 'Model not found');
      const inserted = await tx.$executeRaw`
        INSERT INTO app.components (id, tenant_id, model_id, name, created_by)
        VALUES (${input.id}::uuid, ${actor.tenantId}::uuid, ${modelId}::uuid, ${input.name}, ${actor.userId}::uuid)
        ON CONFLICT (id) DO NOTHING`;
      if (inserted === 0) return { id: input.id, created: false };
      await this.record(tx, actor, {
        action: 'component.create',
        entityType: 'product_model',
        entityId: modelId,
        after: { component: input.name },
      });
      return { id: input.id, created: true };
    });
  }

  updateComponent(
    auth: RequestAuth,
    id: string,
    patch: z.infer<typeof componentPatchSchema>,
    requestId: string,
  ) {
    const actor = actorOf(auth, requestId);
    return this.run(actor, async (tx) => {
      const rows = await tx.$queryRaw<
        { model_id: string; name: string; active: boolean; version: number }[]
      >`
        SELECT model_id::text AS model_id, name, active, version FROM app.components
        WHERE id = ${id}::uuid FOR UPDATE`;
      const row = rows[0];
      checkVersion(row?.version, patch.version, 'Component');
      if (!row) throw new AppError('NOT_FOUND', 'Component not found');
      const next = { name: patch.name ?? row.name, active: patch.active ?? row.active };
      await tx.$executeRaw`
        UPDATE app.components SET name = ${next.name}, active = ${next.active}, updated_at = now(),
          version = version + 1 WHERE id = ${id}::uuid`;
      await this.record(tx, actor, {
        action: 'component.update',
        entityType: 'product_model',
        entityId: row.model_id,
        before: { component: row.name, active: row.active },
        after: { component: next.name, active: next.active },
      });
      return { id, ...next, version: row.version + 1 };
    });
  }

  // --- reading parameters ---------------------------------------------------------------------

  listReadingParameters(auth: RequestAuth) {
    return this.run(
      actorOf(auth, ''),
      (tx) =>
        tx.$queryRaw<
          {
            id: string;
            code: string;
            name: string;
            unit: string;
            model_id: string | null;
            model_name: string | null;
            increasing: boolean;
            active: boolean;
            version: number;
          }[]
        >`
        SELECT r.id::text AS id, r.code, r.name, r.unit, r.model_id::text AS model_id,
               concat_ws(' ', p.family, p.model, p.variant) AS model_name, r.increasing, r.active, r.version
        FROM app.reading_parameters r LEFT JOIN app.product_models p ON p.id = r.model_id
        ORDER BY (r.code = ${OPERATING_HOURS}) DESC, r.name, r.id`,
    );
  }

  createReadingParameter(
    auth: RequestAuth,
    input: z.infer<typeof newReadingParameterSchema>,
    requestId: string,
  ) {
    const actor = actorOf(auth, requestId);
    return this.run(actor, async (tx) => {
      if (input.modelId) {
        const model = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM app.product_models WHERE id = ${input.modelId}::uuid`;
        if (!model[0]) throw new AppError('NOT_FOUND', 'Model not found');
      }
      const inserted = await tx.$executeRaw`
        INSERT INTO app.reading_parameters (id, tenant_id, code, name, unit, model_id, increasing, created_by)
        VALUES (${input.id}::uuid, ${actor.tenantId}::uuid, ${input.code}, ${input.name}, ${input.unit},
                ${input.modelId ?? null}::uuid, ${input.increasing}, ${actor.userId}::uuid)
        ON CONFLICT (id) DO NOTHING`;
      if (inserted === 0) return { id: input.id, created: false };
      await this.record(tx, actor, {
        action: 'reading_parameter.create',
        entityType: 'reading_parameter',
        entityId: input.id,
        after: {
          code: input.code,
          name: input.name,
          unit: input.unit,
          model_id: input.modelId ?? null,
          increasing: input.increasing,
        },
      });
      return { id: input.id, created: true };
    });
  }

  updateReadingParameter(
    auth: RequestAuth,
    id: string,
    patch: z.infer<typeof readingParameterPatchSchema>,
    requestId: string,
  ) {
    const actor = actorOf(auth, requestId);
    return this.run(actor, async (tx) => {
      const rows = await tx.$queryRaw<
        {
          code: string;
          name: string;
          unit: string;
          increasing: boolean;
          active: boolean;
          version: number;
        }[]
      >`SELECT code, name, unit, increasing, active, version FROM app.reading_parameters
        WHERE id = ${id}::uuid FOR UPDATE`;
      const row = rows[0];
      checkVersion(row?.version, patch.version, 'Reading parameter');
      if (!row) throw new AppError('NOT_FOUND', 'Reading parameter not found');
      // Operating hours drive maintenance by hours (FR-MNT-001): always on, always increasing.
      if (row.code === OPERATING_HOURS && (patch.active === false || patch.increasing === false)) {
        throw new AppError('CONFLICT', 'Operating hours stay active and can only go up');
      }
      const next = {
        name: patch.name ?? row.name,
        unit: patch.unit ?? row.unit,
        increasing: patch.increasing ?? row.increasing,
        active: patch.active ?? row.active,
      };
      await tx.$executeRaw`
        UPDATE app.reading_parameters SET name = ${next.name}, unit = ${next.unit},
          increasing = ${next.increasing}, active = ${next.active}, updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      await this.record(tx, actor, {
        action: 'reading_parameter.update',
        entityType: 'reading_parameter',
        entityId: id,
        before: { name: row.name, unit: row.unit, increasing: row.increasing, active: row.active },
        after: next,
      });
      return { id, code: row.code, ...next, version: row.version + 1 };
    });
  }
}

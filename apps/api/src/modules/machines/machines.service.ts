import type {
  MachinesQuery,
  NewMachine,
  attachmentPatchSchema,
  configurationPutSchema,
  machineComponentPatchSchema,
  machinePatchSchema,
  newAttachmentSchema,
  newMachineComponentSchema,
} from '@machinecare/shared';
import type { z } from 'zod';
import { machineInScope, machineReach } from '../../common/access/machine-scope.js';
import { hasPermission } from '../../common/access/permissions.js';
import { type CallerScope, callerScope, tenantAccess } from '../../common/access/scope.js';
import type { AuditChange, AuditService } from '../../common/audit/audit.service.js';
import type { AuthServiceOptions, RequestAuth } from '../../common/auth/auth.service.js';
import { isUniqueViolation } from '../../common/db/errors.js';
import type { Tx } from '../../common/db/prisma.js';
import { withTenant } from '../../common/db/transactions.js';
import { AppError } from '../../common/errors/app-error.js';
import type { FilesService } from '../../common/files/files.service.js';
import { writeMachineEvent } from './machine-events.js';
import type { CatalogueService } from '../catalogue/catalogue.service.js';
import type { CustomersService } from '../customers/customers.service.js';

// Machines (M2-6, FR-MCH-001, FR-MCH-002, FR-MCH-004 V1 part, FR-INS-006 approval part, AC-001,
// AC-016): registration and the machine passport (details, configuration, components,
// documents), and approval of machines registered by a distributor.
//
//  - The Machine ID is the UUID the browser sends, never derived from a serial or external ID.
//    Serials are unique per manufacturer within a tenant, ignoring spaces and case (OD-15): the
//    normalised form is made in SQL with the same expression the table's CHECK uses, so the two
//    always agree. A retired or replaced machine keeps its serial (D-078).
//  - Scope: common/access/machine-scope.ts (404 outside). Writers: machines.manage, and a
//    distributor user only for machines their distributor registered while they are pending or
//    rejected, so approval is never bypassed by a later edit.
//  - A distributor's registration is `pending`, linked to their own distributor from the session
//    (the servicing distributor, D-002); the tenant admin or a service manager approves it or
//    rejects it with a reason (D-077). A rejected machine is kept, and its distributor may correct
//    it and send it again. Only approved machines are used by later modules (usableMachine).
//  - The site belongs to the owner or the operator (D-077). Corrections may move the machine
//    between their sites; the owner, operator, payer and servicing distributor change only
//    through the ownership endpoints (ownership.service.ts, M2-7). A retired or replaced
//    machine is read-only.
//  - Customers, sites and models are read through their modules' services. Every change is
//    audited; registration, approval, rejection, sending again and documents go on the timeline.

export type Actor = { tenantId: string; userId: string; requestId: string };

interface MachineRow {
  id: string;
  manufacturer_id: string;
  model_id: string;
  serial_raw: string | null;
  serial_missing_reason: string | null;
  customer_id: string;
  operator_customer_id: string | null;
  paying_customer_id: string;
  site_id: string;
  manufacture_date: Date | null;
  delivery_date: Date | null;
  installation_date: Date | null;
  activation_date: Date | null;
  retirement_date: Date | null;
  lifecycle_status: string;
  approval_status: string;
  rejection_reason: string | null;
  connectivity_mode: string;
  operating_status: string;
  commercial_refs: string | null;
  selling_distributor_id: string | null;
  created_by_distributor_id: string | null;
  servicing_distributor_id: string | null;
  replaced_by_machine_id: string | null;
  replaces_machine_id: string | null;
  created_at: Date;
  version: number;
}

const day = (d: Date | null) => (d === null ? null : d.toISOString().slice(0, 10));

function checkVersion(current: number, expected: number): void {
  if (current !== expected) {
    throw new AppError('VERSION_CONFLICT', 'This machine was changed by someone else', {
      currentVersion: current,
    });
  }
}

const invalid = (path: string, message: string) =>
  new AppError('VALIDATION_FAILED', message, [{ path, message }]);

/** Whether later modules may use the machine (contracts, service work, readings, QR). */
export function isUsable(machine: { approval_status: string }): boolean {
  return machine.approval_status === 'approved';
}

export class MachinesService {
  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
    private readonly customers: CustomersService,
    private readonly catalogue: CatalogueService,
    private readonly files: FilesService,
  ) {}

  private actor(auth: RequestAuth, requestId: string): Actor {
    return { tenantId: tenantAccess(auth).tenantId, userId: auth.userId, requestId };
  }

  private async run<T>(
    auth: RequestAuth,
    fn: (tx: Tx, scope: CallerScope) => Promise<T>,
  ): Promise<T> {
    try {
      return await withTenant(this.options.app, tenantAccess(auth).tenantId, async (tx) =>
        fn(tx, await callerScope(tx, auth)),
      );
    } catch (error) {
      // Two registrations of one serial at the same moment: the second meets the index.
      if (isUniqueViolation(error, 'machines_serial')) {
        throw new AppError(
          'CONFLICT',
          'A machine of this manufacturer with this serial number is already registered',
          [{ path: 'serial', message: 'This serial number is already registered' }],
        );
      }
      if (isUniqueViolation(error, 'machine_configuration_tenant_id_machine_id_name_key')) {
        throw new AppError('CONFLICT', 'Two configuration entries have the same name');
      }
      throw error;
    }
  }

  private record(tx: Tx, actor: Actor, change: AuditChange) {
    return this.audit.record(tx, { ...actor, kind: 'user' }, change);
  }

  /** A timeline entry (M2-8 shows them). The customer is the owner at the time (D-051). */
  private event(
    tx: Tx,
    actor: Actor,
    machine: { id: string; customer_id: string },
    kind: string,
    summary: string,
  ): Promise<void> {
    return writeMachineEvent(
      tx,
      actor,
      { id: machine.id, customerId: machine.customer_id },
      kind,
      summary,
    );
  }

  private async load(tx: Tx, id: string, lock = false): Promise<MachineRow | undefined> {
    if (lock) await tx.$executeRaw`SELECT 1 FROM app.machines WHERE id = ${id}::uuid FOR UPDATE`;
    const rows = await tx.$queryRaw<MachineRow[]>`
      SELECT m.id::text AS id, m.manufacturer_id::text AS manufacturer_id, m.model_id::text AS model_id,
             m.serial_raw, m.serial_missing_reason, m.customer_id::text AS customer_id,
             m.operator_customer_id::text AS operator_customer_id,
             m.paying_customer_id::text AS paying_customer_id, m.site_id::text AS site_id,
             m.manufacture_date, m.delivery_date, m.installation_date, m.activation_date, m.retirement_date,
             m.lifecycle_status, m.approval_status, m.rejection_reason, m.connectivity_mode,
             m.operating_status, m.commercial_refs,
             m.selling_distributor_id::text AS selling_distributor_id,
             m.created_by_distributor_id::text AS created_by_distributor_id,
             (SELECT l.distributor_id::text FROM app.machine_distributor_links l
              WHERE l.machine_id = m.id AND l.valid_to IS NULL) AS servicing_distributor_id,
             m.replaced_by_machine_id::text AS replaced_by_machine_id,
             (SELECT p.id::text FROM app.machines p WHERE p.replaced_by_machine_id = m.id LIMIT 1)
               AS replaces_machine_id,
             m.created_at, m.version
      FROM app.machines m WHERE m.id = ${id}::uuid`;
    return rows[0];
  }

  /** The machine if it is in the caller's machine scope; otherwise NOT_FOUND. */
  private async visible(tx: Tx, scope: CallerScope, id: string, lock = false) {
    if (!(await machineInScope(tx, scope, id))) {
      throw new AppError('NOT_FOUND', 'Machine not found');
    }
    const row = await this.load(tx, id, lock);
    if (!row) throw new AppError('NOT_FOUND', 'Machine not found');
    return row;
  }

  /** Whether the caller may change this machine (machines.manage is checked by the endpoint). */
  private mayChange(scope: CallerScope, row: MachineRow): boolean {
    if (!hasPermission(scope.roles, 'machines.manage')) return false;
    // A retired or replaced machine is read-only (M2-7 rule 7).
    if (row.lifecycle_status === 'retired' || row.lifecycle_status === 'replaced') return false;
    if (scope.distributorId === null) return true;
    return (
      row.created_by_distributor_id === scope.distributorId &&
      (row.approval_status === 'pending' || row.approval_status === 'rejected')
    );
  }

  private async writable(tx: Tx, scope: CallerScope, id: string, lock = true) {
    const row = await this.visible(tx, scope, id, lock);
    if (row.lifecycle_status === 'retired' || row.lifecycle_status === 'replaced') {
      throw new AppError(
        'CONFLICT',
        `This machine is ${row.lifecycle_status} and can no longer be changed`,
      );
    }
    if (!this.mayChange(scope, row)) {
      throw new AppError(
        'PERMISSION_DENIED',
        scope.distributorId === null
          ? 'You cannot change machines'
          : 'You can change only machines your distributor registered, while they wait for approval or after a rejection. Ask the manufacturer to change this one.',
      );
    }
    return row;
  }

  // --- for later modules ----------------------------------------------------------------------

  /**
   * The machine if later modules may use it: in the caller's scope and approved. A pending or
   * rejected machine is refused (FR-INS-006: no warranty, contract or service work before approval).
   */
  async usableMachine(tx: Tx, scope: CallerScope, id: string): Promise<{ id: string }> {
    const row = await this.visible(tx, scope, id);
    if (!isUsable(row)) {
      throw new AppError(
        'CONFLICT',
        row.approval_status === 'pending'
          ? 'This machine is waiting for approval'
          : 'This machine was rejected',
      );
    }
    return { id: row.id };
  }

  /**
   * Export rows in the import's columns (M2-10): machines in the caller's machine scope. Customers
   * are named by their external ID when they have one, else their legal name; dates in the
   * tenant's format; operating hours are the latest accepted reading.
   */
  async exportRows(
    tx: Tx,
    scope: CallerScope,
    dateFormat: string,
  ): Promise<Record<string, string>[]> {
    const reach = machineReach(scope);
    const rows = await tx.$queryRaw<
      {
        system: string | null;
        external_id: string | null;
        manufacturer: string;
        model: string;
        variant: string | null;
        serial_raw: string | null;
        serial_missing_reason: string | null;
        owner: string;
        operator: string | null;
        site_name: string;
        manufacture_date: Date | null;
        delivery_date: Date | null;
        installation_date: Date | null;
        distributor: string | null;
        hours: number | null;
        commercial_refs: string | null;
      }[]
    >`
      SELECT x.system, x.external_id, mf.name AS manufacturer, p.model, p.variant, m.serial_raw,
             m.serial_missing_reason,
             coalesce((SELECT e.external_id FROM app.external_id_map e WHERE e.entity_type = 'customer'
                       AND e.entity_id = m.customer_id ORDER BY e.system LIMIT 1), o.legal_name) AS owner,
             coalesce((SELECT e.external_id FROM app.external_id_map e WHERE e.entity_type = 'customer'
                       AND e.entity_id = m.operator_customer_id ORDER BY e.system LIMIT 1), op.legal_name) AS operator,
             s.name AS site_name, m.manufacture_date, m.delivery_date, m.installation_date,
             d.name AS distributor,
             (SELECT r.value::float8 FROM app.machine_readings r JOIN app.reading_parameters rp ON rp.id = r.parameter_id
              WHERE r.machine_id = m.id AND r.status = 'accepted' AND rp.code = 'operating_hours'
              ORDER BY r.observed_at DESC LIMIT 1) AS hours,
             m.commercial_refs
      FROM app.machines m
      JOIN app.product_models p ON p.id = m.model_id
      JOIN app.manufacturers mf ON mf.id = m.manufacturer_id
      JOIN app.customers o ON o.id = m.customer_id
      LEFT JOIN app.customers op ON op.id = m.operator_customer_id
      JOIN app.customer_sites s ON s.id = m.site_id
      LEFT JOIN app.machine_distributor_links l ON l.machine_id = m.id AND l.valid_to IS NULL
      LEFT JOIN app.distributors d ON d.id = l.distributor_id
      LEFT JOIN LATERAL (SELECT system, external_id FROM app.external_id_map e
                         WHERE e.entity_type = 'machine' AND e.entity_id = m.id ORDER BY system LIMIT 1) x ON true
      WHERE (${reach.all}::boolean OR l.distributor_id = ${reach.distributorId}::uuid)
      ORDER BY m.created_at, m.id`;
    const date = (value: Date | null) => {
      if (value === null) return '';
      const [y, mo, dd] = value.toISOString().slice(0, 10).split('-');
      return dateFormat
        .replace('YYYY', y ?? '')
        .replace('MM', mo ?? '')
        .replace('DD', dd ?? '');
    };
    return rows.map((r) => ({
      external_system: r.system ?? '',
      external_id: r.external_id ?? '',
      manufacturer: r.manufacturer,
      model: r.model,
      variant: r.variant ?? '',
      serial_number: r.serial_raw ?? '',
      serial_missing_reason: r.serial_missing_reason ?? '',
      owner_customer: r.owner,
      site_name: r.site_name,
      operator_customer: r.operator ?? '',
      manufacture_date: date(r.manufacture_date),
      delivery_date: date(r.delivery_date),
      installation_date: date(r.installation_date),
      distributor: r.distributor ?? '',
      operating_hours: r.hours === null ? '' : String(r.hours),
      commercial_refs: r.commercial_refs ?? '',
    }));
  }

  // --- for the import (M2-10), inside its transaction ------------------------------------------

  /** Machines an import row may mean: by external ID, and by manufacturer and serial. */
  async importMatch(
    tx: Tx,
    key: {
      system: string | null;
      externalId: string | null;
      manufacturerId: string;
      serial: string | null;
    },
  ): Promise<{ byExternal?: string; bySerial?: string }> {
    const external =
      key.system && key.externalId
        ? await tx.$queryRaw<{ id: string }[]>`
            SELECT entity_id::text AS id FROM app.external_id_map
            WHERE entity_type = 'machine' AND system = ${key.system} AND external_id = ${key.externalId}`
        : [];
    const serial =
      key.serial === null
        ? []
        : await tx.$queryRaw<{ id: string }[]>`
            SELECT id::text AS id FROM app.machines
            WHERE manufacturer_id = ${key.manufacturerId}::uuid
              AND serial_norm = upper(regexp_replace(${key.serial}::text, '\\s', '', 'g'))`;
    return {
      ...(external[0] && { byExternal: external[0].id }),
      ...(serial[0] && { bySerial: serial[0].id }),
    };
  }

  /** The machine as the import compares it, with whether the caller may change it. */
  async importSnapshot(tx: Tx, scope: CallerScope, id: string) {
    const visible = await machineInScope(tx, scope, id);
    const row = await this.load(tx, id);
    if (!row) return undefined;
    return {
      visible,
      mayChange: visible && this.mayChange(scope, row),
      modelId: row.model_id,
      serial: row.serial_raw,
      customerId: row.customer_id,
      operatorId: row.operator_customer_id,
      siteId: row.site_id,
      servicingDistributorId: row.servicing_distributor_id,
      manufactureDate: day(row.manufacture_date),
      deliveryDate: day(row.delivery_date),
      installationDate: day(row.installation_date),
      commercialRefs: row.commercial_refs,
      lifecycleStatus: row.lifecycle_status,
    };
  }

  /** A distributor by name, for the import (active ones only). */
  async importDistributor(tx: Tx, name: string): Promise<string | undefined> {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM app.distributors WHERE lower(name) = lower(${name}) AND status = 'active'`;
    return rows[0]?.id;
  }

  /** Changes a machine's dates, site and commercial references from an import, audited. */
  async importUpdate(
    tx: Tx,
    actor: Actor,
    id: string,
    next: {
      siteId: string;
      siteCustomerId: string;
      manufactureDate: string | null;
      deliveryDate: string | null;
      installationDate: string | null;
      commercialRefs: string | null;
    },
  ): Promise<void> {
    const row = await this.load(tx, id, true);
    if (!row) throw new AppError('NOT_FOUND', 'Machine not found');
    await tx.$executeRaw`
      UPDATE app.machines SET site_id = ${next.siteId}::uuid, site_customer_id = ${next.siteCustomerId}::uuid,
        manufacture_date = ${next.manufactureDate}::date, delivery_date = ${next.deliveryDate}::date,
        installation_date = ${next.installationDate}::date, commercial_refs = ${next.commercialRefs},
        updated_at = now(), version = version + 1
      WHERE id = ${id}::uuid`;
    await this.record(tx, actor, {
      action: 'machine.update',
      entityType: 'machine',
      entityId: id,
      reason: 'Import',
      before: {
        site_id: row.site_id,
        manufacture_date: day(row.manufacture_date),
        delivery_date: day(row.delivery_date),
        installation_date: day(row.installation_date),
        commercial_refs: row.commercial_refs,
      },
      after: {
        site_id: next.siteId,
        manufacture_date: next.manufactureDate,
        delivery_date: next.deliveryDate,
        installation_date: next.installationDate,
        commercial_refs: next.commercialRefs,
      },
    });
    if (next.siteId !== row.site_id) {
      await writeMachineEvent(
        tx,
        actor,
        { id, customerId: row.customer_id },
        'machine.relocated',
        'Moved to another site (import)',
        undefined,
        'import',
      );
    }
  }

  /** Records the machine's ID in another system: the import's re-run key. */
  async importExternalId(
    tx: Tx,
    actor: Actor,
    machineId: string,
    system: string,
    externalId: string,
  ) {
    await tx.$executeRaw`
      INSERT INTO app.external_id_map (tenant_id, entity_type, entity_id, system, external_id, created_by)
      VALUES (${actor.tenantId}::uuid, 'machine', ${machineId}::uuid, ${system}, ${externalId}, ${actor.userId}::uuid)
      ON CONFLICT (tenant_id, system, entity_type, entity_id) DO NOTHING`;
  }

  /** The latest accepted reading of a parameter, by observed time. */
  async latestAccepted(
    tx: Tx,
    machineId: string,
    parameterId: string,
  ): Promise<number | undefined> {
    const rows = await tx.$queryRaw<{ value: number }[]>`
      SELECT value::float8 AS value FROM app.machine_readings
      WHERE machine_id = ${machineId}::uuid AND parameter_id = ${parameterId}::uuid AND status = 'accepted'
      ORDER BY observed_at DESC, recorded_at DESC LIMIT 1`;
    return rows[0]?.value;
  }

  /** An accepted operating-hours reading from an import (source `import`), audited and on the timeline. */
  async importReading(
    tx: Tx,
    actor: Actor,
    machine: { id: string; customerId: string },
    parameter: { id: string; unit: string },
    value: number,
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO app.machine_readings (tenant_id, machine_id, parameter_id, value, unit, source_type,
                                        observed_at, recorded_by, status, created_by)
      VALUES (${actor.tenantId}::uuid, ${machine.id}::uuid, ${parameter.id}::uuid, ${value.toFixed(3)}::numeric,
              ${parameter.unit}, 'import', now(), ${actor.userId}::uuid, 'accepted', ${actor.userId}::uuid)`;
    await this.record(tx, actor, {
      action: 'machine_reading.create',
      entityType: 'machine',
      entityId: machine.id,
      reason: 'Import',
      after: { parameter_id: parameter.id, value, unit: parameter.unit, status: 'accepted' },
    });
    await writeMachineEvent(
      tx,
      actor,
      machine,
      'reading.recorded',
      `Operating hours: ${String(Number(value.toFixed(3)))} ${parameter.unit} imported`,
      undefined,
      'import',
    );
  }

  // --- serials --------------------------------------------------------------------------------

  /** AC-001: refuses a serial this manufacturer already has in the tenant (spaces, case ignored). */
  private async checkSerialFree(
    tx: Tx,
    scope: CallerScope,
    manufacturerId: string,
    serial: string | null,
    exceptId: string | null,
  ): Promise<void> {
    if (serial === null) return;
    const rows = await tx.$queryRaw<{ id: string; lifecycle_status: string }[]>`
      SELECT id::text AS id, lifecycle_status FROM app.machines
      WHERE manufacturer_id = ${manufacturerId}::uuid
        AND serial_norm = upper(regexp_replace(${serial}::text, '\\s', '', 'g'))
        AND (${exceptId}::uuid IS NULL OR id <> ${exceptId}::uuid)`;
    const taken = rows[0];
    if (!taken) return;
    // A link only to a machine the caller may open; otherwise the same words without it.
    const machineId = (await machineInScope(tx, scope, taken.id)) ? taken.id : null;
    const retired = taken.lifecycle_status === 'retired' || taken.lifecycle_status === 'replaced';
    throw new AppError(
      'CONFLICT',
      retired
        ? `This serial belongs to ${taken.lifecycle_status} machine`
        : 'A machine of this manufacturer with this serial number is already registered',
      { path: 'serial', machineId, lifecycleStatus: taken.lifecycle_status },
    );
  }

  // --- the site and the paying customer -------------------------------------------------------

  /**
   * The site's customer must be the owner or the operator, and the payer one of them (D-044,
   * D-077). `siteChosen` says whether the person picked the site in this request.
   */
  private async placement(
    tx: Tx,
    owner: string,
    operator: string | null,
    siteId: string,
    siteChosen: boolean,
    paying: 'owner' | 'operator',
  ) {
    if (operator === owner) {
      throw invalid(
        'operatorCustomerId',
        'The operator must be a different customer from the owner',
      );
    }
    const site = await this.customers.siteOf(tx, siteId);
    if (site.customerId !== owner && site.customerId !== operator) {
      throw invalid(
        'siteId',
        siteChosen
          ? 'Choose a site of the owner or of the operator'
          : 'The machine is at a site of the operator you removed or changed. Choose its new site.',
      );
    }
    if (siteChosen && site.status !== 'active') {
      throw invalid('siteId', 'This site is inactive. Choose another site.');
    }
    if (paying === 'owner') return { siteCustomerId: site.customerId, payingId: owner };
    if (operator === null) {
      throw invalid('payingCustomer', 'There is no operator to pay. Choose the owner.');
    }
    return { siteCustomerId: site.customerId, payingId: operator };
  }

  private async checkCustomer(tx: Tx, scope: CallerScope, id: string, path: string) {
    const customer = await this.customers.customerInScope(tx, scope, id);
    if (customer.status !== 'active') throw invalid(path, 'This customer is inactive');
  }

  private async checkDistributor(tx: Tx, id: string | null | undefined, path: string) {
    if (!id) return;
    const rows = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM app.distributors WHERE id = ${id}::uuid`;
    if (!rows[0]) throw new AppError('NOT_FOUND', 'Distributor not found');
    if (rows[0].status !== 'active') throw invalid(path, 'This distributor is inactive');
  }

  // --- registration ---------------------------------------------------------------------------

  register(auth: RequestAuth, input: NewMachine, requestId: string) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const existing = await tx.$queryRaw<{ model_id: string; customer_id: string }[]>`
        SELECT model_id::text AS model_id, customer_id::text AS customer_id
        FROM app.machines WHERE id = ${input.id}::uuid`;
      if (existing[0]) {
        if (
          existing[0].model_id !== input.modelId ||
          existing[0].customer_id !== input.customerId
        ) {
          throw new AppError('CONFLICT', 'Another machine already has this ID; reload the form');
        }
        return { id: input.id, created: false };
      }
      const { approvalStatus } = await this.insertMachine(tx, scope, actor, input);
      return { id: input.id, created: true, approvalStatus };
    });
  }

  /**
   * Registers a machine inside the caller's transaction: registration (above) and Replace
   * (M2-7), which registers the new machine and retires the old one together.
   */
  async insertMachine(
    tx: Tx,
    scope: CallerScope,
    actor: Actor,
    input: NewMachine,
  ): Promise<{ approvalStatus: 'approved' | 'pending' }> {
    const model = await this.catalogue.modelForMachine(tx, input.modelId);
    if (!model.active) throw invalid('modelId', 'This model is no longer in the catalogue');
    await this.checkCustomer(tx, scope, input.customerId, 'customerId');
    const operator = input.operatorCustomerId ?? null;
    if (operator !== null) await this.checkCustomer(tx, scope, operator, 'operatorCustomerId');
    const place = await this.placement(
      tx,
      input.customerId,
      operator,
      input.siteId,
      true,
      input.payingCustomer,
    );
    const serial = input.serial ?? null;
    await this.checkSerialFree(tx, scope, model.manufacturerId, serial, null);
    // A distributor user's machine is linked to their own distributor, from the session, and
    // waits for approval (4.2, D-077); staff choose the servicing distributor, if any.
    const servicing =
      scope.distributorId !== null ? scope.distributorId : (input.servicingDistributorId ?? null);
    if (scope.distributorId === null) {
      await this.checkDistributor(tx, servicing, 'servicingDistributorId');
    }
    await this.checkDistributor(tx, input.sellingDistributorId, 'sellingDistributorId');
    const approval: 'approved' | 'pending' = scope.distributorId === null ? 'approved' : 'pending';
    for (const c of input.components ?? []) {
      if (c.componentId)
        await this.catalogue.checkComponentOfModel(tx, c.componentId, input.modelId);
    }
    await tx.$executeRaw`
        INSERT INTO app.machines (id, tenant_id, manufacturer_id, model_id, serial_raw, serial_norm,
                                  serial_missing_reason, customer_id, operator_customer_id, paying_customer_id,
                                  site_id, site_customer_id, manufacture_date, delivery_date, installation_date,
                                  activation_date, approval_status, connectivity_mode, commercial_refs,
                                  selling_distributor_id, created_by_distributor_id, created_by)
        VALUES (${input.id}::uuid, ${actor.tenantId}::uuid, ${model.manufacturerId}::uuid, ${input.modelId}::uuid,
                ${serial}, upper(regexp_replace(${serial}::text, '\\s', '', 'g')),
                ${serial === null ? (input.serialMissingReason?.trim() ?? null) : null},
                ${input.customerId}::uuid, ${operator}::uuid, ${place.payingId}::uuid,
                ${input.siteId}::uuid, ${place.siteCustomerId}::uuid,
                ${input.manufactureDate ?? null}::date, ${input.deliveryDate ?? null}::date,
                ${input.installationDate ?? null}::date, ${input.activationDate ?? null}::date,
                ${approval}, ${input.connectivityMode ?? 'not_configured'}, ${input.commercialRefs ?? null},
                ${input.sellingDistributorId ?? null}::uuid, ${scope.distributorId}::uuid, ${actor.userId}::uuid)`;
    if (servicing !== null) {
      await tx.$executeRaw`
          INSERT INTO app.machine_distributor_links (tenant_id, machine_id, distributor_id, reason, created_by)
          VALUES (${actor.tenantId}::uuid, ${input.id}::uuid, ${servicing}::uuid, 'Registered', ${actor.userId}::uuid)`;
    }
    for (const entry of input.configuration ?? []) {
      await tx.$executeRaw`
          INSERT INTO app.machine_configuration (tenant_id, machine_id, name, value, created_by)
          VALUES (${actor.tenantId}::uuid, ${input.id}::uuid, ${entry.name}, ${entry.value}, ${actor.userId}::uuid)`;
    }
    for (const c of input.components ?? []) await this.insertComponent(tx, actor, input.id, c);
    await this.record(tx, actor, {
      action: 'machine.create',
      entityType: 'machine',
      entityId: input.id,
      after: {
        model_id: input.modelId,
        serial,
        serial_missing_reason: serial === null ? (input.serialMissingReason ?? null) : null,
        customer_id: input.customerId,
        operator_customer_id: operator,
        paying_customer_id: place.payingId,
        site_id: input.siteId,
        approval_status: approval,
        servicing_distributor_id: servicing,
        selling_distributor_id: input.sellingDistributorId ?? null,
        created_by_distributor_id: scope.distributorId,
        configuration: (input.configuration ?? []).map((e) => e.name),
        components: (input.components ?? []).map((c) => c.name),
      },
    });
    await this.event(
      tx,
      actor,
      { id: input.id, customer_id: input.customerId },
      'machine.registered',
      approval === 'pending' ? 'Registered by the distributor; waiting for approval' : 'Registered',
    );
    return { approvalStatus: approval };
  }

  // --- list and passport ----------------------------------------------------------------------

  list(auth: RequestAuth, query: MachinesQuery) {
    return this.run(auth, async (tx, scope) => {
      const reach = machineReach(scope);
      const search = query.search ? query.search.replace(/[\\%_]/g, (ch) => `\\${ch}`) : null;
      const customerIds = query.search ? await this.customers.matchingIds(tx, query.search) : [];
      const modelIds = query.search ? await this.catalogue.matchingModelIds(tx, query.search) : [];
      const status = query.status ?? null;
      const approval = status === 'pending' || status === 'rejected' ? status : null;
      const lifecycle = status !== null && approval === null ? status : null;
      const customer = query.customerId ?? null;
      const rows = await tx.$queryRaw<
        {
          id: string;
          model_id: string;
          serial_raw: string | null;
          serial_missing_reason: string | null;
          customer_id: string;
          operator_customer_id: string | null;
          site_id: string;
          lifecycle_status: string;
          approval_status: string;
          created_at: Date;
          total: number;
        }[]
      >`
        SELECT m.id::text AS id, m.model_id::text AS model_id, m.serial_raw, m.serial_missing_reason,
               m.customer_id::text AS customer_id, m.operator_customer_id::text AS operator_customer_id,
               m.site_id::text AS site_id, m.lifecycle_status, m.approval_status, m.created_at,
               count(*) OVER ()::int AS total
        FROM app.machines m
        WHERE (${reach.all}::boolean
               OR EXISTS (SELECT 1 FROM app.machine_distributor_links l
                          WHERE l.tenant_id = m.tenant_id AND l.machine_id = m.id AND l.valid_to IS NULL
                            AND l.distributor_id = ${reach.distributorId}::uuid))
          AND (${customer}::uuid IS NULL OR m.customer_id = ${customer}::uuid
               OR m.operator_customer_id = ${customer}::uuid)
          AND (${query.modelId ?? null}::uuid IS NULL OR m.model_id = ${query.modelId ?? null}::uuid)
          AND (${approval}::text IS NULL OR m.approval_status = ${approval})
          AND (${lifecycle}::text IS NULL OR (m.approval_status = 'approved' AND m.lifecycle_status = ${lifecycle}))
          AND (${search}::text IS NULL
               OR m.serial_norm LIKE '%' || upper(regexp_replace(${search}::text, '\\s', '', 'g')) || '%'
               OR m.customer_id = ANY(${customerIds}::uuid[])
               OR m.operator_customer_id = ANY(${customerIds}::uuid[])
               OR m.model_id = ANY(${modelIds}::uuid[]))
        ORDER BY m.created_at DESC, m.id
        LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`;
      const names = await this.customers.names(
        tx,
        [...new Set(rows.flatMap((r) => [r.customer_id, r.operator_customer_id ?? r.customer_id]))],
        [...new Set(rows.map((r) => r.site_id))],
      );
      const models = await this.catalogue.modelNames(tx, [...new Set(rows.map((r) => r.model_id))]);
      return {
        items: rows.map((r) => ({
          id: r.id,
          serial: r.serial_raw,
          serialMissingReason: r.serial_missing_reason,
          model: models.get(r.model_id)?.model ?? '',
          manufacturer: models.get(r.model_id)?.manufacturer ?? '',
          owner: names.customers.get(r.customer_id) ?? '',
          operator: r.operator_customer_id
            ? (names.customers.get(r.operator_customer_id) ?? '')
            : null,
          site: names.sites.get(r.site_id) ?? '',
          lifecycleStatus: r.lifecycle_status,
          approvalStatus: r.approval_status,
          createdAt: r.created_at,
        })),
        total: rows[0]?.total ?? 0,
        page: query.page,
        pageSize: query.pageSize,
      };
    });
  }

  get(auth: RequestAuth, id: string) {
    return this.run(auth, async (tx, scope) => {
      const row = await this.visible(tx, scope, id);
      const customerIds = [row.customer_id, row.operator_customer_id].filter(
        (c): c is string => c !== null,
      );
      const names = await this.customers.names(tx, customerIds, [row.site_id]);
      const model = (await this.catalogue.modelNames(tx, [row.model_id])).get(row.model_id);
      const distributorIds = [
        row.servicing_distributor_id,
        row.selling_distributor_id,
        row.created_by_distributor_id,
      ].filter((d): d is string => d !== null);
      const distributors = new Map(
        (
          await tx.$queryRaw<{ id: string; name: string }[]>`
            SELECT id::text AS id, name FROM app.distributors WHERE id = ANY(${distributorIds}::uuid[])`
        ).map((d) => [d.id, d.name]),
      );
      const party = (d: string | null) =>
        d === null ? null : { id: d, name: distributors.get(d) ?? '' };
      const customer = (c: string | null) =>
        c === null ? null : { id: c, name: names.customers.get(c) ?? '' };
      const mayChange = this.mayChange(scope, row);
      return {
        id: row.id,
        serial: row.serial_raw,
        serialMissingReason: row.serial_missing_reason,
        manufacturer: { id: row.manufacturer_id, name: model?.manufacturer ?? '' },
        model: { id: row.model_id, name: model?.model ?? '' },
        owner: customer(row.customer_id),
        operator: customer(row.operator_customer_id),
        payingCustomer: {
          ...customer(row.paying_customer_id),
          kind: row.paying_customer_id === row.customer_id ? 'owner' : 'operator',
        },
        site: { id: row.site_id, name: names.sites.get(row.site_id) ?? '' },
        manufactureDate: day(row.manufacture_date),
        deliveryDate: day(row.delivery_date),
        installationDate: day(row.installation_date),
        activationDate: day(row.activation_date),
        retirementDate: day(row.retirement_date),
        lifecycleStatus: row.lifecycle_status,
        approvalStatus: row.approval_status,
        rejectionReason: row.rejection_reason,
        connectivityMode: row.connectivity_mode,
        operatingStatus: row.operating_status,
        commercialRefs: row.commercial_refs,
        servicingDistributor: party(row.servicing_distributor_id),
        sellingDistributor: party(row.selling_distributor_id),
        createdByDistributor: party(row.created_by_distributor_id),
        createdAt: row.created_at,
        version: row.version,
        configuration: await this.configurationOf(tx, id),
        components: await this.componentsOf(tx, id),
        /** Later modules use only usable machines (usableMachine): approved ones. */
        usable: isUsable(row),
        canChange: mayChange,
        canApprove:
          hasPermission(scope.roles, 'machines.approve') && row.approval_status === 'pending',
        canResubmit: mayChange && row.approval_status === 'rejected',
        // M2-7: owner, operator, payer and distributor changes, replace and retire.
        canTransfer:
          hasPermission(scope.roles, 'machines.transfer') &&
          row.approval_status === 'approved' &&
          row.lifecycle_status !== 'retired' &&
          row.lifecycle_status !== 'replaced',
        replacedBy: row.replaced_by_machine_id,
        replaces: row.replaces_machine_id,
      };
    });
  }

  // --- corrections ----------------------------------------------------------------------------

  update(
    auth: RequestAuth,
    id: string,
    patch: z.infer<typeof machinePatchSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const row = await this.writable(tx, scope, id);
      checkVersion(row.version, patch.version);
      let manufacturerId = row.manufacturer_id;
      if (patch.modelId !== undefined && patch.modelId !== row.model_id) {
        const model = await this.catalogue.modelForMachine(tx, patch.modelId);
        if (!model.active) throw invalid('modelId', 'This model is no longer in the catalogue');
        manufacturerId = model.manufacturerId;
      }
      const serialChanged = patch.serial !== undefined || patch.serialMissingReason !== undefined;
      const serial = serialChanged ? (patch.serial ?? null) : row.serial_raw;
      const missingReason = serialChanged
        ? serial === null
          ? (patch.serialMissingReason?.trim() ?? null)
          : null
        : row.serial_missing_reason;
      if (serialChanged || manufacturerId !== row.manufacturer_id) {
        await this.checkSerialFree(tx, scope, manufacturerId, serial, id);
      }
      // Moving between sites of the current owner or operator (M2-7 answer 2). The owner,
      // operator and payer change only through the ownership endpoints.
      const place = await this.placement(
        tx,
        row.customer_id,
        row.operator_customer_id,
        patch.siteId ?? row.site_id,
        patch.siteId !== undefined,
        row.paying_customer_id === row.customer_id ? 'owner' : 'operator',
      );
      if (patch.sellingDistributorId !== undefined) {
        await this.checkDistributor(tx, patch.sellingDistributorId, 'sellingDistributorId');
      }
      const pick = <T>(value: T | undefined, current: T) => (value === undefined ? current : value);
      const next = {
        model_id: patch.modelId ?? row.model_id,
        manufacturer_id: manufacturerId,
        serial_raw: serial,
        serial_missing_reason: missingReason,
        site_id: patch.siteId ?? row.site_id,
        site_customer_id: place.siteCustomerId,
        manufacture_date: pick(patch.manufactureDate, day(row.manufacture_date)),
        delivery_date: pick(patch.deliveryDate, day(row.delivery_date)),
        installation_date: pick(patch.installationDate, day(row.installation_date)),
        activation_date: pick(patch.activationDate, day(row.activation_date)),
        connectivity_mode: patch.connectivityMode ?? row.connectivity_mode,
        commercial_refs: pick(patch.commercialRefs, row.commercial_refs),
        selling_distributor_id: pick(patch.sellingDistributorId, row.selling_distributor_id),
      };
      await tx.$executeRaw`
        UPDATE app.machines SET model_id = ${next.model_id}::uuid, manufacturer_id = ${next.manufacturer_id}::uuid,
          serial_raw = ${next.serial_raw}, serial_norm = upper(regexp_replace(${next.serial_raw}::text, '\\s', '', 'g')),
          serial_missing_reason = ${next.serial_missing_reason},
          site_id = ${next.site_id}::uuid, site_customer_id = ${next.site_customer_id}::uuid,
          manufacture_date = ${next.manufacture_date}::date, delivery_date = ${next.delivery_date}::date,
          installation_date = ${next.installation_date}::date, activation_date = ${next.activation_date}::date,
          connectivity_mode = ${next.connectivity_mode}, commercial_refs = ${next.commercial_refs},
          selling_distributor_id = ${next.selling_distributor_id}::uuid,
          updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      const before = {
        model_id: row.model_id,
        manufacturer_id: row.manufacturer_id,
        serial_raw: row.serial_raw,
        serial_missing_reason: row.serial_missing_reason,
        site_id: row.site_id,
        manufacture_date: day(row.manufacture_date),
        delivery_date: day(row.delivery_date),
        installation_date: day(row.installation_date),
        activation_date: day(row.activation_date),
        connectivity_mode: row.connectivity_mode,
        commercial_refs: row.commercial_refs,
        selling_distributor_id: row.selling_distributor_id,
      };
      await this.record(tx, actor, {
        action: 'machine.update',
        entityType: 'machine',
        entityId: id,
        before,
        after: { ...next, site_customer_id: undefined },
      });
      if (next.site_id !== row.site_id) {
        await this.event(tx, actor, row, 'machine.relocated', 'Moved to another site');
      }
      return { id, version: row.version + 1 };
    });
  }

  // --- approval (FR-INS-006 approval part, D-077) ---------------------------------------------

  decide(
    auth: RequestAuth,
    id: string,
    decision:
      { version: number; approve: true } | { version: number; approve: false; reason: string },
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      // The row lock makes two approvers at the same moment give one result and one 409.
      const row = await this.visible(tx, scope, id, true);
      checkVersion(row.version, decision.version);
      if (row.approval_status !== 'pending') {
        throw new AppError('CONFLICT', 'This machine is not waiting for approval');
      }
      const status = decision.approve ? 'approved' : 'rejected';
      const reason = decision.approve ? null : decision.reason;
      await tx.$executeRaw`
        UPDATE app.machines SET approval_status = ${status}, rejection_reason = ${reason},
          updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      await this.record(tx, actor, {
        action: decision.approve ? 'machine.approve' : 'machine.reject',
        entityType: 'machine',
        entityId: id,
        before: { approval_status: 'pending' },
        after: { approval_status: status, rejection_reason: reason },
      });
      await this.event(
        tx,
        actor,
        row,
        decision.approve ? 'machine.approved' : 'machine.rejected',
        decision.approve ? 'Approved' : `Rejected: ${reason}`,
      );
      return { id, version: row.version + 1, approvalStatus: status };
    });
  }

  /** A rejected machine, corrected, goes back to pending; the reason stays in its history. */
  resubmit(auth: RequestAuth, id: string, version: number, requestId: string) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const row = await this.writable(tx, scope, id);
      checkVersion(row.version, version);
      if (row.approval_status !== 'rejected') {
        throw new AppError('CONFLICT', 'Only a rejected machine can be sent again');
      }
      await tx.$executeRaw`
        UPDATE app.machines SET approval_status = 'pending', rejection_reason = NULL,
          updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      await this.record(tx, actor, {
        action: 'machine.resubmit',
        entityType: 'machine',
        entityId: id,
        before: { approval_status: 'rejected', rejection_reason: row.rejection_reason },
        after: { approval_status: 'pending', rejection_reason: null },
      });
      await this.event(
        tx,
        actor,
        row,
        'machine.resubmitted',
        'Corrected and sent again for approval',
      );
      return { id, version: row.version + 1, approvalStatus: 'pending' };
    });
  }

  // --- configuration (name and value pairs) ---------------------------------------------------

  private async configurationOf(tx: Tx, machineId: string) {
    return tx.$queryRaw<{ name: string; value: string }[]>`
      SELECT name, value FROM app.machine_configuration
      WHERE machine_id = ${machineId}::uuid AND value <> '' ORDER BY lower(name), name`;
  }

  getConfiguration(auth: RequestAuth, id: string) {
    return this.run(auth, async (tx, scope) => {
      const row = await this.visible(tx, scope, id);
      return { version: row.version, entries: await this.configurationOf(tx, id) };
    });
  }

  /**
   * The whole list. A name left out is removed: its value becomes empty and it is hidden (rows
   * are never deleted, D-078); the same name added again is restored. Names match ignoring case.
   */
  putConfiguration(
    auth: RequestAuth,
    id: string,
    input: z.infer<typeof configurationPutSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const row = await this.writable(tx, scope, id);
      checkVersion(row.version, input.version);
      const current = await tx.$queryRaw<{ id: string; name: string; value: string }[]>`
        SELECT id::text AS id, name, value FROM app.machine_configuration WHERE machine_id = ${id}::uuid`;
      const byName = new Map(current.map((c) => [c.name.toLowerCase(), c]));
      const wanted = new Set(input.entries.map((e) => e.name.toLowerCase()));
      for (const entry of input.entries) {
        const found = byName.get(entry.name.toLowerCase());
        if (!found) {
          await tx.$executeRaw`
            INSERT INTO app.machine_configuration (tenant_id, machine_id, name, value, created_by)
            VALUES (${actor.tenantId}::uuid, ${id}::uuid, ${entry.name}, ${entry.value}, ${actor.userId}::uuid)`;
        } else if (found.value !== entry.value || found.name !== entry.name) {
          await tx.$executeRaw`
            UPDATE app.machine_configuration SET name = ${entry.name}, value = ${entry.value},
              updated_at = now(), version = version + 1
            WHERE id = ${found.id}::uuid`;
        }
      }
      for (const c of current) {
        if (c.value !== '' && !wanted.has(c.name.toLowerCase())) {
          await tx.$executeRaw`
            UPDATE app.machine_configuration SET value = '', updated_at = now(), version = version + 1
            WHERE id = ${c.id}::uuid`;
        }
      }
      await tx.$executeRaw`
        UPDATE app.machines SET updated_at = now(), version = version + 1 WHERE id = ${id}::uuid`;
      const shown = (list: { name: string; value: string }[]) =>
        Object.fromEntries(list.filter((e) => e.value !== '').map((e) => [e.name, e.value]));
      await this.record(tx, actor, {
        action: 'machine.configuration.update',
        entityType: 'machine',
        entityId: id,
        before: shown(current),
        after: shown(input.entries),
      });
      return { version: row.version + 1, entries: await this.configurationOf(tx, id) };
    });
  }

  // --- components (flat list, FR-MCH-004 V1 part) ---------------------------------------------

  private async componentsOf(tx: Tx, machineId: string) {
    const rows = await tx.$queryRaw<
      {
        id: string;
        component_id: string | null;
        name: string;
        serial: string | null;
        installed_at: Date | null;
        removed_at: Date | null;
        version: number;
      }[]
    >`
      SELECT id::text AS id, component_id::text AS component_id, name, serial, installed_at, removed_at, version
      FROM app.machine_components WHERE machine_id = ${machineId}::uuid
      ORDER BY removed_at NULLS FIRST, lower(name), id`;
    return rows.map((r) => ({
      id: r.id,
      componentId: r.component_id,
      name: r.name,
      serial: r.serial,
      installedAt: day(r.installed_at),
      removedAt: day(r.removed_at),
      version: r.version,
    }));
  }

  private async insertComponent(
    tx: Tx,
    actor: Actor,
    machineId: string,
    c: z.infer<typeof newMachineComponentSchema>,
  ) {
    await tx.$executeRaw`
      INSERT INTO app.machine_components (id, tenant_id, machine_id, component_id, name, serial, installed_at, created_by)
      VALUES (${c.id}::uuid, ${actor.tenantId}::uuid, ${machineId}::uuid, ${c.componentId ?? null}::uuid,
              ${c.name}, ${c.serial || null}, ${c.installedAt ?? null}::date, ${actor.userId}::uuid)`;
  }

  addComponent(
    auth: RequestAuth,
    machineId: string,
    input: z.infer<typeof newMachineComponentSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const row = await this.writable(tx, scope, machineId);
      const existing = await tx.$queryRaw<{ machine_id: string }[]>`
        SELECT machine_id::text AS machine_id FROM app.machine_components WHERE id = ${input.id}::uuid`;
      if (existing[0]) {
        if (existing[0].machine_id !== machineId) {
          throw new AppError('CONFLICT', 'Another component already has this ID; reload the form');
        }
        return { id: input.id, created: false };
      }
      if (input.componentId) {
        await this.catalogue.checkComponentOfModel(tx, input.componentId, row.model_id);
      }
      await this.insertComponent(tx, actor, machineId, input);
      await this.record(tx, actor, {
        action: 'machine_component.create',
        entityType: 'machine',
        entityId: machineId,
        after: { id: input.id, name: input.name, serial: input.serial ?? null },
      });
      return { id: input.id, created: true };
    });
  }

  updateComponent(
    auth: RequestAuth,
    id: string,
    patch: z.infer<typeof machineComponentPatchSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const rows = await tx.$queryRaw<
        {
          machine_id: string;
          name: string;
          serial: string | null;
          installed_at: Date | null;
          removed_at: Date | null;
          version: number;
        }[]
      >`SELECT machine_id::text AS machine_id, name, serial, installed_at, removed_at, version
        FROM app.machine_components WHERE id = ${id}::uuid FOR UPDATE`;
      const component = rows[0];
      if (!component) throw new AppError('NOT_FOUND', 'Component not found');
      await this.writable(tx, scope, component.machine_id, false);
      if (component.version !== patch.version) {
        throw new AppError('VERSION_CONFLICT', 'This component was changed by someone else', {
          currentVersion: component.version,
        });
      }
      const before = {
        name: component.name,
        serial: component.serial,
        installed_at: day(component.installed_at),
        removed_at: day(component.removed_at),
      };
      const next = {
        name: patch.name ?? before.name,
        serial: patch.serial === undefined ? before.serial : patch.serial || null,
        installed_at: patch.installedAt === undefined ? before.installed_at : patch.installedAt,
        removed_at: patch.removedAt === undefined ? before.removed_at : patch.removedAt,
      };
      if (next.removed_at && next.installed_at && next.removed_at < next.installed_at) {
        throw invalid('removedAt', 'The removal date is before the installation date');
      }
      await tx.$executeRaw`
        UPDATE app.machine_components SET name = ${next.name}, serial = ${next.serial},
          installed_at = ${next.installed_at}::date, removed_at = ${next.removed_at}::date,
          updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      await this.record(tx, actor, {
        action: 'machine_component.update',
        entityType: 'machine',
        entityId: component.machine_id,
        before,
        after: next,
      });
      return { id, version: component.version + 1 };
    });
  }

  // --- documents (the shared files service; this module's scope and writer rules) -------------

  listDocuments(auth: RequestAuth, machineId: string) {
    return this.files.listAttachments(auth, { kind: 'machine', id: machineId }, (tx, scope) =>
      this.visible(tx, scope, machineId),
    );
  }

  addDocument(
    auth: RequestAuth,
    machineId: string,
    input: z.infer<typeof newAttachmentSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    let owner = '';
    return this.files.attach(auth, { kind: 'machine', id: machineId }, input, requestId, {
      check: async (tx, scope) => {
        const row = await this.writable(tx, scope, machineId);
        owner = row.customer_id;
        return { customerId: row.customer_id };
      },
      added: (tx, attachment) =>
        this.event(
          tx,
          actor,
          { id: machineId, customer_id: owner },
          'machine.document_added',
          `Document added: ${attachment.title}`,
        ),
    });
  }

  updateDocument(
    auth: RequestAuth,
    machineId: string,
    id: string,
    patch: z.infer<typeof attachmentPatchSchema>,
    requestId: string,
  ) {
    return this.files.updateAttachment(
      auth,
      'machine',
      id,
      patch,
      requestId,
      async (tx, scope, ownerId) => {
        if (ownerId !== machineId) throw new AppError('NOT_FOUND', 'Document not found');
        await this.writable(tx, scope, machineId, false);
      },
    );
  }
}

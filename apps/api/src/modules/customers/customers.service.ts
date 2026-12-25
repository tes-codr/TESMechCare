import type {
  CustomersQuery,
  NewCustomer,
  contactPatchSchema,
  customerPatchSchema,
  externalIdSchema,
  newContactSchema,
  newRelationshipSchema,
  newSiteSchema,
  sitePatchSchema,
} from '@machinecare/shared';
import type { z } from 'zod';
import { type CallerScope, callerScope, tenantAccess } from '../../common/access/scope.js';
import type { AuditChange, AuditService } from '../../common/audit/audit.service.js';
import type { AuthServiceOptions, RequestAuth } from '../../common/auth/auth.service.js';
import { isUniqueViolation } from '../../common/db/errors.js';
import type { Tx } from '../../common/db/prisma.js';
import { withTenant } from '../../common/db/transactions.js';
import { normaliseEmail } from '../../common/email.js';
import { AppError } from '../../common/errors/app-error.js';
import { siteOf } from './customer-lookups.js';

// Customers of a tenant (M2-4, FR-CUS-001 to FR-CUS-003, FR-CUS-005 V1 part, AC-001, AC-016):
// customers with their sites, contacts, relationships and external IDs.
//
// AccessScope (architecture 4.2): staff see every customer. A distributor user sees the
// customers their distributor created, and the owners and operators of machines with an active
// link to their distributor; anything else is 404 (AC-016). A distributor admin may change only
// the customers their own distributor created. Permissions (customers.view, customers.manage)
// are checked by the endpoints.
//
// Nothing is deleted except relationship links: customers, sites and contacts are made
// inactive. GSTIN is not unique (D-077): the detail says how many other customers use it, so
// the screen can warn. Contact consent records its time. Every change is audited.

export type Actor = { tenantId: string; userId: string; requestId: string };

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

const json = (value: unknown) =>
  value === null || value === undefined ? null : JSON.stringify(value);

export interface CustomerSummary {
  id: string;
  legal_name: string;
  display_name: string;
  tax_id: string | null;
  status: string;
  city: string | null;
  sites: number;
  created_by_distributor: string | null;
  total: number;
}

export class CustomersService {
  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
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
      if (isUniqueViolation(error, 'customer_sites') || isUniqueViolation(error, 'site_name')) {
        throw new AppError('CONFLICT', 'This customer already has a site with this name');
      }
      if (isUniqueViolation(error, 'customer_relationships_one_each')) {
        throw new AppError('CONFLICT', 'This relationship is already recorded');
      }
      if (
        isUniqueViolation(error, 'external_id_map_tenant_id_system_entity_type_external_id_key')
      ) {
        throw new AppError(
          'CONFLICT',
          'Another customer already has this external ID in that system',
        );
      }
      throw error;
    }
  }

  private record(tx: Tx, actor: Actor, change: AuditChange) {
    return this.audit.record(tx, { ...actor, kind: 'user' }, change);
  }

  /** The customer if the caller may see it; otherwise NOT_FOUND. With `change`, also may change it. */
  private async inScope(tx: Tx, scope: CallerScope, id: string, change = false) {
    const d = scope.distributorId;
    const rows = await tx.$queryRaw<{ id: string; created_by_distributor_id: string | null }[]>`
      SELECT c.id::text AS id, c.created_by_distributor_id::text AS created_by_distributor_id
      FROM app.customers c
      WHERE c.id = ${id}::uuid
        AND (${d}::uuid IS NULL OR c.created_by_distributor_id = ${d}::uuid
             OR EXISTS (SELECT 1 FROM app.machines m
                        JOIN app.machine_distributor_links l
                          ON l.tenant_id = m.tenant_id AND l.machine_id = m.id AND l.valid_to IS NULL
                        WHERE l.distributor_id = ${d}::uuid
                          AND (m.customer_id = c.id OR m.operator_customer_id = c.id)))`;
    const row = rows[0];
    if (!row) throw new AppError('NOT_FOUND', 'Customer not found');
    if (
      change &&
      scope.distributorId !== null &&
      row.created_by_distributor_id !== scope.distributorId
    ) {
      throw new AppError(
        'PERMISSION_DENIED',
        'Only customers your distributor added can be changed by you. Ask the manufacturer to change this one.',
      );
    }
    return row;
  }

  // --- for other modules (machines), inside their transaction ---------------------------------

  /** The customer's status if it is in the caller's customer scope; otherwise NOT_FOUND. */
  async customerInScope(tx: Tx, scope: CallerScope, id: string): Promise<{ status: string }> {
    await this.inScope(tx, scope, id);
    const rows = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM app.customers WHERE id = ${id}::uuid`;
    return { status: rows[0]?.status ?? 'inactive' };
  }

  /** The site's customer and status; NOT_FOUND if there is no such site. */
  siteOf(tx: Tx, siteId: string): Promise<{ customerId: string; status: string }> {
    return siteOf(tx, siteId);
  }

  /** Display names of customers and sites, by ID. */
  async names(tx: Tx, customerIds: string[], siteIds: string[]) {
    const customers = await tx.$queryRaw<{ id: string; name: string }[]>`
      SELECT id::text AS id, display_name AS name FROM app.customers WHERE id = ANY(${customerIds}::uuid[])`;
    const sites = await tx.$queryRaw<{ id: string; name: string }[]>`
      SELECT id::text AS id, name FROM app.customer_sites WHERE id = ANY(${siteIds}::uuid[])`;
    return {
      customers: new Map(customers.map((c) => [c.id, c.name])),
      sites: new Map(sites.map((s) => [s.id, s.name])),
    };
  }

  /** Customers whose legal or display name contains the text (for searching machines). */
  async matchingIds(tx: Tx, search: string): Promise<string[]> {
    const pattern = `%${search.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM app.customers
      WHERE legal_name ILIKE ${pattern} OR display_name ILIKE ${pattern} LIMIT 500`;
    return rows.map((r) => r.id);
  }

  // --- customers ------------------------------------------------------------------------------

  list(auth: RequestAuth, query: CustomersQuery) {
    return this.run(auth, async (tx, scope) => {
      const search = query.search
        ? `%${query.search.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`
        : null;
      const d = scope.distributorId;
      const rows = await tx.$queryRaw<CustomerSummary[]>`
        SELECT c.id::text AS id, c.legal_name, c.display_name, c.tax_id, c.status,
               c.billing_address->>'city' AS city,
               (SELECT count(*)::int FROM app.customer_sites s
                WHERE s.customer_id = c.id AND s.status = 'active') AS sites,
               dist.name AS created_by_distributor, count(*) OVER ()::int AS total
        FROM app.customers c LEFT JOIN app.distributors dist ON dist.id = c.created_by_distributor_id
        WHERE (${d}::uuid IS NULL OR c.created_by_distributor_id = ${d}::uuid
               OR EXISTS (SELECT 1 FROM app.machines m
                          JOIN app.machine_distributor_links l
                            ON l.tenant_id = m.tenant_id AND l.machine_id = m.id AND l.valid_to IS NULL
                          WHERE l.distributor_id = ${d}::uuid
                            AND (m.customer_id = c.id OR m.operator_customer_id = c.id)))
          AND (${search}::text IS NULL OR c.display_name ILIKE ${search} OR c.legal_name ILIKE ${search}
               OR c.tax_id ILIKE ${search}
               OR EXISTS (SELECT 1 FROM app.customer_sites s WHERE s.customer_id = c.id
                          AND (s.name ILIKE ${search} OR s.address->>'city' ILIKE ${search})))
          AND (${query.status ?? null}::text IS NULL OR c.status = ${query.status ?? null})
        ORDER BY lower(c.display_name), c.id
        LIMIT ${query.pageSize} OFFSET ${(query.page - 1) * query.pageSize}`;
      return {
        items: rows.map((r) => ({ ...r, total: undefined })),
        total: rows[0]?.total ?? 0,
        page: query.page,
        pageSize: query.pageSize,
      };
    });
  }

  get(auth: RequestAuth, id: string) {
    return this.run(auth, async (tx, scope) => {
      const row = await this.inScope(tx, scope, id);
      const customers = await tx.$queryRaw<
        {
          id: string;
          legal_name: string;
          display_name: string;
          tax_id: string | null;
          billing_address: unknown;
          status: string;
          communication_prefs: unknown;
          consent_at: Date | null;
          version: number;
          created_by_distributor: string | null;
        }[]
      >`
        SELECT c.id::text AS id, c.legal_name, c.display_name, c.tax_id, c.billing_address, c.status,
               c.communication_prefs, c.consent_at, c.version, d.name AS created_by_distributor
        FROM app.customers c LEFT JOIN app.distributors d ON d.id = c.created_by_distributor_id
        WHERE c.id = ${row.id}::uuid`;
      const sites = await tx.$queryRaw<unknown[]>`
        SELECT id::text AS id, name, address, timezone, operating_hours, access_instructions, status, version
        FROM app.customer_sites WHERE customer_id = ${row.id}::uuid ORDER BY status, lower(name), id`;
      const contacts = await tx.$queryRaw<unknown[]>`
        SELECT id::text AS id, site_id::text AS site_id, name, email::text AS email, phone, role,
               communication_prefs, consent_at, status, version
        FROM app.contacts WHERE customer_id = ${row.id}::uuid ORDER BY status, lower(name), id`;
      const relationships = await tx.$queryRaw<unknown[]>`
        SELECT r.id::text AS id, r.kind, r.related_customer_id::text AS related_customer_id,
               rc.display_name AS related_customer_name, r.distributor_id::text AS distributor_id,
               d.name AS distributor_name
        FROM app.customer_relationships r
        LEFT JOIN app.customers rc ON rc.id = r.related_customer_id
        LEFT JOIN app.distributors d ON d.id = r.distributor_id
        WHERE r.customer_id = ${row.id}::uuid ORDER BY r.kind, r.created_at`;
      const externalIds = await tx.$queryRaw<unknown[]>`
        SELECT system, external_id, version FROM app.external_id_map
        WHERE entity_type = 'customer' AND entity_id = ${row.id}::uuid ORDER BY system`;
      const customer = customers[0];
      if (!customer) throw new AppError('NOT_FOUND', 'Customer not found');
      return {
        ...customer,
        sites,
        contacts,
        relationships,
        externalIds,
        // D-077: GSTIN is not unique; the screen warns when others use it (count only, no names).
        sameGstinCount: customer.tax_id ? await this.gstinCount(tx, customer.tax_id, row.id) : 0,
        canChange:
          scope.distributorId === null || row.created_by_distributor_id === scope.distributorId,
      };
    });
  }

  /** How many other customers of this tenant use the GSTIN (D-077: a warning, never a block). */
  async gstinUsers(auth: RequestAuth, gstinValue: string, exceptId?: string) {
    return this.run(auth, async (tx) => ({
      count: await this.gstinCount(tx, gstinValue, exceptId),
    }));
  }

  private async gstinCount(tx: Tx, gstinValue: string, exceptId?: string): Promise<number> {
    const rows = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM app.customers
      WHERE tax_id = ${gstinValue} AND (${exceptId ?? null}::uuid IS NULL OR id <> ${exceptId ?? null}::uuid)`;
    return rows[0]?.n ?? 0;
  }

  /**
   * A customer with its sites and contacts, inside the caller's transaction: the Add customer
   * screen (below) and the import (M2-10). Audited.
   */
  async createIn(tx: Tx, scope: CallerScope, actor: Actor, input: NewCustomer): Promise<void> {
    this.checkSiteNames(input.sites.map((s) => s.name));
    const siteIds = new Set(input.sites.map((s) => s.id));
    for (const c of input.contacts ?? []) {
      if (c.siteId && !siteIds.has(c.siteId)) {
        throw new AppError('VALIDATION_FAILED', 'A contact names a site that is not in this form');
      }
    }
    // A distributor user's customers belong to their distributor, from the session (4.2).
    await tx.$executeRaw`
      INSERT INTO app.customers (id, tenant_id, legal_name, display_name, tax_id, billing_address,
                                 created_by_distributor_id, communication_prefs, consent_at, created_by)
      VALUES (${input.id}::uuid, ${actor.tenantId}::uuid, ${input.legalName},
              ${input.displayName?.trim() || input.legalName}, ${input.taxId ?? null},
              ${json(input.billingAddress)}::jsonb, ${scope.distributorId}::uuid,
              ${json(input.communicationPrefs ?? {})}::jsonb,
              ${input.consent ? new Date() : null}::timestamptz, ${actor.userId}::uuid)`;
    for (const site of input.sites) await this.insertSite(tx, actor, input.id, site);
    for (const contact of input.contacts ?? [])
      await this.insertContact(tx, actor, input.id, contact);
    await this.record(tx, actor, {
      action: 'customer.create',
      entityType: 'customer',
      entityId: input.id,
      after: {
        legal_name: input.legalName,
        tax_id: input.taxId ?? null,
        created_by_distributor_id: scope.distributorId,
        sites: input.sites.map((s) => s.name),
        contacts: (input.contacts ?? []).map((c) => c.name),
      },
    });
  }

  /**
   * Export rows in the import's columns (M2-10): one per site, or per contact of a site; only
   * customers in the caller's scope.
   */
  async exportRows(tx: Tx, scope: CallerScope): Promise<Record<string, string>[]> {
    const d = scope.distributorId;
    const rows = await tx.$queryRaw<
      {
        system: string | null;
        external_id: string | null;
        legal_name: string;
        display_name: string;
        tax_id: string | null;
        billing: Record<string, string> | null;
        site_name: string;
        site: Record<string, string> | null;
        access: string | null;
        contact_name: string | null;
        contact_email: string | null;
        contact_phone: string | null;
        contact_role: string | null;
      }[]
    >`
      SELECT x.system, x.external_id, c.legal_name, c.display_name, c.tax_id, c.billing_address AS billing,
             s.name AS site_name, s.address AS site, s.access_instructions AS access,
             k.name AS contact_name, k.email::text AS contact_email, k.phone AS contact_phone, k.role AS contact_role
      FROM app.customers c
      JOIN app.customer_sites s ON s.customer_id = c.id AND s.status = 'active'
      LEFT JOIN app.contacts k ON k.customer_id = c.id AND k.site_id = s.id AND k.status = 'active'
      LEFT JOIN LATERAL (SELECT system, external_id FROM app.external_id_map m
                         WHERE m.entity_type = 'customer' AND m.entity_id = c.id ORDER BY system LIMIT 1) x ON true
      WHERE c.status = 'active'
        AND (${d}::uuid IS NULL OR c.created_by_distributor_id = ${d}::uuid
             OR EXISTS (SELECT 1 FROM app.machines m
                        JOIN app.machine_distributor_links l
                          ON l.tenant_id = m.tenant_id AND l.machine_id = m.id AND l.valid_to IS NULL
                        WHERE l.distributor_id = ${d}::uuid
                          AND (m.customer_id = c.id OR m.operator_customer_id = c.id)))
      ORDER BY lower(c.legal_name), c.id, lower(s.name), k.name`;
    return rows.map((r) => ({
      external_system: r.system ?? '',
      external_id: r.external_id ?? '',
      legal_name: r.legal_name,
      display_name: r.display_name === r.legal_name ? '' : r.display_name,
      gstin: r.tax_id ?? '',
      billing_line1: r.billing?.['line1'] ?? '',
      billing_line2: r.billing?.['line2'] ?? '',
      billing_city: r.billing?.['city'] ?? '',
      billing_state: r.billing?.['state'] ?? '',
      billing_pin: r.billing?.['postalCode'] ?? '',
      billing_country: r.billing?.['country'] ?? '',
      site_name: r.site_name,
      site_line1: r.site?.['line1'] ?? '',
      site_city: r.site?.['city'] ?? '',
      site_state: r.site?.['state'] ?? '',
      site_pin: r.site?.['postalCode'] ?? '',
      site_access_instructions: r.access ?? '',
      contact_name: r.contact_name ?? '',
      contact_email: r.contact_email ?? '',
      contact_phone: r.contact_phone ?? '',
      contact_role: r.contact_role ?? '',
    }));
  }

  // --- for the import (M2-10), inside its transaction ------------------------------------------

  /**
   * Customers an import row may mean: by external ID, else GSTIN plus legal name (D-077), else
   * the exact legal name. More than one is for review, never a guess (Q-M2-4).
   */
  async importMatches(
    tx: Tx,
    key: {
      system?: string | null;
      externalId?: string | null;
      gstin?: string | null;
      legalName?: string | null;
    },
  ): Promise<string[]> {
    if (key.system && key.externalId) {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT entity_id::text AS id FROM app.external_id_map
        WHERE entity_type = 'customer' AND system = ${key.system} AND external_id = ${key.externalId}`;
      if (rows.length > 0) return rows.map((r) => r.id);
    }
    if (key.gstin && key.legalName) {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM app.customers
        WHERE tax_id = ${key.gstin} AND lower(legal_name) = lower(${key.legalName}) ORDER BY id`;
      if (rows.length > 0) return rows.map((r) => r.id);
    }
    if (key.legalName) {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM app.customers
        WHERE lower(legal_name) = lower(${key.legalName}) ORDER BY id`;
      return rows.map((r) => r.id);
    }
    return [];
  }

  /** A customer named in a machines file: external ID in any system, else GSTIN, else legal name. */
  async importReference(tx: Tx, reference: string): Promise<string[]> {
    const byExternal = await tx.$queryRaw<{ id: string }[]>`
      SELECT DISTINCT entity_id::text AS id FROM app.external_id_map
      WHERE entity_type = 'customer' AND external_id = ${reference}`;
    if (byExternal.length > 0) return byExternal.map((r) => r.id);
    const byGstin = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM app.customers WHERE tax_id = upper(${reference})`;
    if (byGstin.length > 0) return byGstin.map((r) => r.id);
    const byName = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM app.customers WHERE lower(legal_name) = lower(${reference})`;
    return byName.map((r) => r.id);
  }

  /** Whether the caller may see this customer, and change it (the import's scope rule). */
  async importAccess(tx: Tx, scope: CallerScope, id: string): Promise<'change' | 'view' | 'none'> {
    try {
      await this.inScope(tx, scope, id, true);
      return 'change';
    } catch (error) {
      if (error instanceof AppError && error.code === 'PERMISSION_DENIED') return 'view';
      if (error instanceof AppError && error.code === 'NOT_FOUND') return 'none';
      throw error;
    }
  }

  /** The customer, its sites and contacts, as the import compares them. */
  async importSnapshot(tx: Tx, id: string) {
    const rows = await tx.$queryRaw<
      {
        legal_name: string;
        display_name: string;
        tax_id: string | null;
        billing_address: unknown;
        status: string;
      }[]
    >`SELECT legal_name, display_name, tax_id, billing_address, status
      FROM app.customers WHERE id = ${id}::uuid`;
    const sites = await tx.$queryRaw<
      {
        id: string;
        name: string;
        address: unknown;
        access_instructions: string | null;
        status: string;
      }[]
    >`SELECT id::text AS id, name, address, access_instructions, status FROM app.customer_sites
      WHERE customer_id = ${id}::uuid`;
    const contacts = await tx.$queryRaw<
      { id: string; email: string | null; phone: string | null }[]
    >`
      SELECT id::text AS id, email::text AS email, phone FROM app.contacts WHERE customer_id = ${id}::uuid`;
    return { customer: rows[0], sites, contacts };
  }

  /** Changes the customer's display name, GSTIN and billing address from an import, audited. */
  async importUpdate(
    tx: Tx,
    actor: Actor,
    id: string,
    next: { displayName: string; taxId: string | null; billingAddress: unknown },
  ): Promise<void> {
    const before = await tx.$queryRaw<
      { display_name: string; tax_id: string | null; billing_address: unknown }[]
    >`SELECT display_name, tax_id, billing_address FROM app.customers WHERE id = ${id}::uuid FOR UPDATE`;
    await tx.$executeRaw`
      UPDATE app.customers SET display_name = ${next.displayName}, tax_id = ${next.taxId},
        billing_address = ${json(next.billingAddress)}::jsonb, updated_at = now(), version = version + 1
      WHERE id = ${id}::uuid`;
    await this.record(tx, actor, {
      action: 'customer.update',
      entityType: 'customer',
      entityId: id,
      reason: 'Import',
      before: before[0],
      after: {
        display_name: next.displayName,
        tax_id: next.taxId,
        billing_address: next.billingAddress,
      },
    });
  }

  /** A new site of an existing customer, from an import, audited. */
  async importSite(tx: Tx, actor: Actor, customerId: string, site: z.infer<typeof newSiteSchema>) {
    await this.insertSite(tx, actor, customerId, site);
    await this.record(tx, actor, {
      action: 'customer_site.create',
      entityType: 'customer',
      entityId: customerId,
      reason: 'Import',
      after: { site_id: site.id, name: site.name },
    });
  }

  /** Changes a site's address and access instructions from an import, audited. */
  async importSiteUpdate(
    tx: Tx,
    actor: Actor,
    customerId: string,
    siteId: string,
    next: { address: unknown; accessInstructions: string | null },
  ): Promise<void> {
    await tx.$executeRaw`
      UPDATE app.customer_sites SET address = ${json(next.address)}::jsonb,
        access_instructions = ${next.accessInstructions}, updated_at = now(), version = version + 1
      WHERE id = ${siteId}::uuid AND customer_id = ${customerId}::uuid`;
    await this.record(tx, actor, {
      action: 'customer_site.update',
      entityType: 'customer',
      entityId: customerId,
      reason: 'Import',
      after: { site_id: siteId, ...next },
    });
  }

  /** A new contact of an existing customer, from an import, audited. */
  async importContact(
    tx: Tx,
    actor: Actor,
    customerId: string,
    c: z.infer<typeof newContactSchema>,
  ): Promise<void> {
    await this.insertContact(tx, actor, customerId, c);
    await this.record(tx, actor, {
      action: 'contact.create',
      entityType: 'customer',
      entityId: customerId,
      reason: 'Import',
      after: { contact_id: c.id, name: c.name },
    });
  }

  /** Records the customer's ID in another system: the import's re-run key. */
  async importExternalId(
    tx: Tx,
    actor: Actor,
    customerId: string,
    system: string,
    externalId: string,
  ): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO app.external_id_map (tenant_id, entity_type, entity_id, system, external_id, created_by)
      VALUES (${actor.tenantId}::uuid, 'customer', ${customerId}::uuid, ${system}, ${externalId},
              ${actor.userId}::uuid)
      ON CONFLICT (tenant_id, system, entity_type, entity_id) DO NOTHING`;
  }

  /** A customer with its sites and contacts, in one transaction. */
  create(auth: RequestAuth, input: NewCustomer, requestId: string) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const existing = await tx.$queryRaw<{ legal_name: string }[]>`
        SELECT legal_name FROM app.customers WHERE id = ${input.id}::uuid`;
      if (existing[0]) {
        if (existing[0].legal_name !== input.legalName) {
          throw new AppError('CONFLICT', 'Another customer already has this ID; reload the form');
        }
        return { id: input.id, created: false };
      }
      await this.createIn(tx, scope, actor, input);
      return { id: input.id, created: true };
    });
  }

  update(
    auth: RequestAuth,
    id: string,
    patch: z.infer<typeof customerPatchSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      await this.inScope(tx, scope, id, true);
      const rows = await tx.$queryRaw<
        {
          legal_name: string;
          display_name: string;
          tax_id: string | null;
          billing_address: unknown;
          communication_prefs: unknown;
          consent_at: Date | null;
          status: string;
          version: number;
        }[]
      >`SELECT legal_name, display_name, tax_id, billing_address, communication_prefs, consent_at, status, version
        FROM app.customers WHERE id = ${id}::uuid FOR UPDATE`;
      const row = rows[0];
      checkVersion(row?.version, patch.version, 'Customer');
      if (!row) throw new AppError('NOT_FOUND', 'Customer not found');
      const next = {
        legal_name: patch.legalName ?? row.legal_name,
        display_name: patch.displayName?.trim() || row.display_name,
        tax_id: patch.taxId === undefined ? row.tax_id : patch.taxId,
        billing_address:
          patch.billingAddress === undefined ? row.billing_address : patch.billingAddress,
        communication_prefs: patch.communicationPrefs ?? row.communication_prefs,
        consent_at:
          patch.consent === undefined
            ? row.consent_at
            : patch.consent
              ? (row.consent_at ?? new Date())
              : null,
        status: patch.status ?? row.status,
      };
      await tx.$executeRaw`
        UPDATE app.customers SET legal_name = ${next.legal_name}, display_name = ${next.display_name},
          tax_id = ${next.tax_id}, billing_address = ${json(next.billing_address)}::jsonb,
          communication_prefs = ${json(next.communication_prefs)}::jsonb,
          consent_at = ${next.consent_at}::timestamptz, status = ${next.status},
          updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      await this.record(tx, actor, {
        action:
          next.status !== row.status
            ? `customer.${next.status === 'active' ? 'reactivate' : 'deactivate'}`
            : 'customer.update',
        entityType: 'customer',
        entityId: id,
        before: { ...row, version: undefined },
        after: next,
      });
      return { id, version: row.version + 1 };
    });
  }

  // --- sites ----------------------------------------------------------------------------------

  private checkSiteNames(names: string[]): void {
    const seen = new Set<string>();
    for (const name of names.map((n) => n.trim().toLowerCase())) {
      if (seen.has(name)) throw new AppError('CONFLICT', 'Two sites have the same name');
      seen.add(name);
    }
  }

  private async insertSite(
    tx: Tx,
    actor: Actor,
    customerId: string,
    site: z.infer<typeof newSiteSchema>,
  ) {
    const clash = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM app.customer_sites
      WHERE customer_id = ${customerId}::uuid AND lower(name) = lower(${site.name}) AND id <> ${site.id}::uuid`;
    if (clash[0]) throw new AppError('CONFLICT', 'This customer already has a site with this name');
    return tx.$executeRaw`
      INSERT INTO app.customer_sites (id, tenant_id, customer_id, name, address, timezone, operating_hours,
                                      access_instructions, created_by)
      VALUES (${site.id}::uuid, ${actor.tenantId}::uuid, ${customerId}::uuid, ${site.name},
              ${json(site.address)}::jsonb, ${site.timezone ?? null},
              ${json(site.operatingHours ? { text: site.operatingHours } : null)}::jsonb,
              ${site.accessInstructions ?? null}, ${actor.userId}::uuid)
      ON CONFLICT (id) DO NOTHING`;
  }

  addSite(
    auth: RequestAuth,
    customerId: string,
    site: z.infer<typeof newSiteSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      await this.inScope(tx, scope, customerId, true);
      const inserted = await this.insertSite(tx, actor, customerId, site);
      if (inserted === 0) return { id: site.id, created: false };
      await this.record(tx, actor, {
        action: 'customer_site.create',
        entityType: 'customer',
        entityId: customerId,
        after: { site: site.name },
      });
      return { id: site.id, created: true };
    });
  }

  updateSite(
    auth: RequestAuth,
    siteId: string,
    patch: z.infer<typeof sitePatchSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const rows = await tx.$queryRaw<
        {
          customer_id: string;
          name: string;
          address: unknown;
          timezone: string | null;
          operating_hours: { text?: string } | null;
          access_instructions: string | null;
          status: string;
          version: number;
        }[]
      >`SELECT customer_id::text AS customer_id, name, address, timezone, operating_hours, access_instructions,
               status, version FROM app.customer_sites WHERE id = ${siteId}::uuid FOR UPDATE`;
      const row = rows[0];
      if (!row) throw new AppError('NOT_FOUND', 'Site not found');
      await this.inScope(tx, scope, row.customer_id, true);
      checkVersion(row.version, patch.version, 'Site');
      if (patch.name && patch.name.trim().toLowerCase() !== row.name.trim().toLowerCase()) {
        const clash = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM app.customer_sites
          WHERE customer_id = ${row.customer_id}::uuid AND lower(name) = lower(${patch.name}) AND id <> ${siteId}::uuid`;
        if (clash[0])
          throw new AppError('CONFLICT', 'This customer already has a site with this name');
      }
      if (patch.status === 'inactive' && row.status === 'active') {
        const machines = await tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM app.machines
          WHERE site_id = ${siteId}::uuid AND lifecycle_status NOT IN ('retired', 'replaced')`;
        if ((machines[0]?.n ?? 0) > 0) {
          throw new AppError('CONFLICT', 'Machines are still at this site. Move them first.');
        }
      }
      const next = {
        name: patch.name ?? row.name,
        address: patch.address === undefined ? row.address : patch.address,
        timezone: patch.timezone === undefined ? row.timezone : patch.timezone,
        operating_hours:
          patch.operatingHours === undefined
            ? row.operating_hours
            : patch.operatingHours
              ? { text: patch.operatingHours }
              : null,
        access_instructions:
          patch.accessInstructions === undefined
            ? row.access_instructions
            : patch.accessInstructions,
        status: patch.status ?? row.status,
      };
      await tx.$executeRaw`
        UPDATE app.customer_sites SET name = ${next.name}, address = ${json(next.address)}::jsonb,
          timezone = ${next.timezone}, operating_hours = ${json(next.operating_hours)}::jsonb,
          access_instructions = ${next.access_instructions}, status = ${next.status},
          updated_at = now(), version = version + 1
        WHERE id = ${siteId}::uuid`;
      await this.record(tx, actor, {
        action: 'customer_site.update',
        entityType: 'customer',
        entityId: row.customer_id,
        before: { site: row.name, status: row.status },
        after: { site: next.name, status: next.status },
      });
      return { id: siteId, version: row.version + 1 };
    });
  }

  // --- contacts -------------------------------------------------------------------------------

  /** A contact's site must be one of the customer's own sites (FR-CUS-002). */
  private async checkSite(
    tx: Tx,
    customerId: string,
    siteId: string | null | undefined,
  ): Promise<void> {
    if (!siteId) return;
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM app.customer_sites WHERE id = ${siteId}::uuid AND customer_id = ${customerId}::uuid`;
    if (!rows[0]) throw new AppError('NOT_FOUND', 'Site not found for this customer');
  }

  private async insertContact(
    tx: Tx,
    actor: Actor,
    customerId: string,
    c: z.infer<typeof newContactSchema>,
  ) {
    await this.checkSite(tx, customerId, c.siteId);
    return tx.$executeRaw`
      INSERT INTO app.contacts (id, tenant_id, customer_id, site_id, name, email, phone, role,
                                communication_prefs, consent_at, created_by)
      VALUES (${c.id}::uuid, ${actor.tenantId}::uuid, ${customerId}::uuid, ${c.siteId ?? null}::uuid, ${c.name},
              ${c.email ? normaliseEmail(c.email) : null}::app.citext, ${c.phone ?? null}, ${c.role ?? null},
              ${json(c.communicationPrefs ?? {})}::jsonb, ${c.consent ? new Date() : null}::timestamptz,
              ${actor.userId}::uuid)
      ON CONFLICT (id) DO NOTHING`;
  }

  addContact(
    auth: RequestAuth,
    customerId: string,
    contact: z.infer<typeof newContactSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      await this.inScope(tx, scope, customerId, true);
      const inserted = await this.insertContact(tx, actor, customerId, contact);
      if (inserted === 0) return { id: contact.id, created: false };
      await this.record(tx, actor, {
        action: 'contact.create',
        entityType: 'customer',
        entityId: customerId,
        after: { contact: contact.name, consent: contact.consent === true },
      });
      return { id: contact.id, created: true };
    });
  }

  updateContact(
    auth: RequestAuth,
    contactId: string,
    patch: z.infer<typeof contactPatchSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const rows = await tx.$queryRaw<
        {
          customer_id: string;
          site_id: string | null;
          name: string;
          email: string | null;
          phone: string | null;
          role: string | null;
          communication_prefs: unknown;
          consent_at: Date | null;
          status: string;
          version: number;
        }[]
      >`SELECT customer_id::text AS customer_id, site_id::text AS site_id, name, email::text AS email, phone,
               role, communication_prefs, consent_at, status, version
        FROM app.contacts WHERE id = ${contactId}::uuid FOR UPDATE`;
      const row = rows[0];
      if (!row) throw new AppError('NOT_FOUND', 'Contact not found');
      await this.inScope(tx, scope, row.customer_id, true);
      checkVersion(row.version, patch.version, 'Contact');
      if (patch.siteId) await this.checkSite(tx, row.customer_id, patch.siteId);
      const next = {
        site_id: patch.siteId === undefined ? row.site_id : patch.siteId,
        name: patch.name ?? row.name,
        email:
          patch.email === undefined ? row.email : patch.email ? normaliseEmail(patch.email) : null,
        phone: patch.phone === undefined ? row.phone : patch.phone,
        role: patch.role === undefined ? row.role : patch.role,
        communication_prefs: patch.communicationPrefs ?? row.communication_prefs,
        consent_at:
          patch.consent === undefined
            ? row.consent_at
            : patch.consent
              ? (row.consent_at ?? new Date())
              : null,
        status: patch.status ?? row.status,
      };
      if (!next.email && !next.phone) {
        throw new AppError('VALIDATION_FAILED', 'Give an email address or a phone number', [
          { path: 'email', message: 'Give an email address or a phone number' },
        ]);
      }
      await tx.$executeRaw`
        UPDATE app.contacts SET site_id = ${next.site_id}::uuid, name = ${next.name},
          email = ${next.email}::app.citext, phone = ${next.phone}, role = ${next.role},
          communication_prefs = ${json(next.communication_prefs)}::jsonb, consent_at = ${next.consent_at}::timestamptz,
          status = ${next.status}, updated_at = now(), version = version + 1
        WHERE id = ${contactId}::uuid`;
      await this.record(tx, actor, {
        action: 'contact.update',
        entityType: 'customer',
        entityId: row.customer_id,
        before: { contact: row.name, consent: row.consent_at !== null, status: row.status },
        after: { contact: next.name, consent: next.consent_at !== null, status: next.status },
      });
      return { id: contactId, version: row.version + 1 };
    });
  }

  // --- relationships and external IDs ---------------------------------------------------------

  addRelationship(
    auth: RequestAuth,
    customerId: string,
    input: z.infer<typeof newRelationshipSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      await this.inScope(tx, scope, customerId, true);
      if (input.relatedCustomerId) {
        if (input.relatedCustomerId === customerId) {
          throw new AppError('VALIDATION_FAILED', 'A customer cannot be related to itself');
        }
        await this.inScope(tx, scope, input.relatedCustomerId);
      }
      if (input.distributorId) {
        const found = await tx.$queryRaw<{ id: string }[]>`
          SELECT id::text AS id FROM app.distributors WHERE id = ${input.distributorId}::uuid`;
        if (!found[0]) throw new AppError('NOT_FOUND', 'Distributor not found');
      }
      const rows = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO app.customer_relationships (tenant_id, customer_id, kind, related_customer_id, distributor_id, created_by)
        VALUES (${actor.tenantId}::uuid, ${customerId}::uuid, ${input.kind}, ${input.relatedCustomerId ?? null}::uuid,
                ${input.distributorId ?? null}::uuid, ${actor.userId}::uuid)
        RETURNING id::text AS id`;
      await this.record(tx, actor, {
        action: 'customer_relationship.create',
        entityType: 'customer',
        entityId: customerId,
        after: {
          kind: input.kind,
          related_customer_id: input.relatedCustomerId ?? null,
          distributor_id: input.distributorId ?? null,
        },
      });
      return { id: rows[0]?.id };
    });
  }

  /** A relationship is a link, not a business record: it is removed, and the removal audited. */
  removeRelationship(auth: RequestAuth, relationshipId: string, requestId: string) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      const rows = await tx.$queryRaw<
        {
          customer_id: string;
          kind: string;
          related_customer_id: string | null;
          distributor_id: string | null;
        }[]
      >`SELECT customer_id::text AS customer_id, kind, related_customer_id::text AS related_customer_id,
               distributor_id::text AS distributor_id
        FROM app.customer_relationships WHERE id = ${relationshipId}::uuid FOR UPDATE`;
      const row = rows[0];
      if (!row) throw new AppError('NOT_FOUND', 'Relationship not found');
      await this.inScope(tx, scope, row.customer_id, true);
      await tx.$executeRaw`DELETE FROM app.customer_relationships WHERE id = ${relationshipId}::uuid`;
      await this.record(tx, actor, {
        action: 'customer_relationship.remove',
        entityType: 'customer',
        entityId: row.customer_id,
        before: {
          kind: row.kind,
          related_customer_id: row.related_customer_id,
          distributor_id: row.distributor_id,
        },
      });
    });
  }

  /** Sets the customer's ID in an external system (FR-CUS-005); the system name is typed (D-077). */
  setExternalId(
    auth: RequestAuth,
    customerId: string,
    input: z.infer<typeof externalIdSchema>,
    requestId: string,
  ) {
    const actor = this.actor(auth, requestId);
    return this.run(auth, async (tx, scope) => {
      await this.inScope(tx, scope, customerId, true);
      const rows = await tx.$queryRaw<{ external_id: string }[]>`
        SELECT external_id FROM app.external_id_map
        WHERE entity_type = 'customer' AND entity_id = ${customerId}::uuid AND system = ${input.system} FOR UPDATE`;
      const before = rows[0]?.external_id ?? null;
      if (before === input.externalId) return { system: input.system, externalId: before };
      if (before === null) {
        await tx.$executeRaw`
          INSERT INTO app.external_id_map (tenant_id, entity_type, entity_id, system, external_id, created_by)
          VALUES (${actor.tenantId}::uuid, 'customer', ${customerId}::uuid, ${input.system}, ${input.externalId},
                  ${actor.userId}::uuid)`;
      } else {
        await tx.$executeRaw`
          UPDATE app.external_id_map SET external_id = ${input.externalId}, updated_at = now(), version = version + 1
          WHERE entity_type = 'customer' AND entity_id = ${customerId}::uuid AND system = ${input.system}`;
      }
      await this.record(tx, actor, {
        action: 'customer.external_id_set',
        entityType: 'customer',
        entityId: customerId,
        before: { system: input.system, external_id: before },
        after: { system: input.system, external_id: input.externalId },
      });
      return { system: input.system, externalId: input.externalId };
    });
  }
}

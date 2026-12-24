import { randomUUID } from 'node:crypto';
import {
  CUSTOMER_COLUMNS,
  CUSTOMER_REQUIRED,
  IMPORT_ERROR_CODES,
  type ImportErrorCode,
  type ImportKind,
  MACHINE_COLUMNS,
  MACHINE_REQUIRED,
  type NewCustomer,
  type NewMachine,
  contactPhone,
  gstin as gstinSchema,
} from '@machinecare/shared';
import { z } from 'zod';
import type { CallerScope } from '../../common/access/scope.js';
import type { Tx } from '../../common/db/prisma.js';
import type { CatalogueService } from '../catalogue/catalogue.service.js';
import type { CustomersService } from '../customers/customers.service.js';
import type { Actor } from '../machines/machines.service.js';
import type { MachinesService } from '../machines/machines.service.js';
import { type CsvRow, parseDate } from './csv-file.js';

// The import plan (M2-10, architecture plan section 4; the owner's rules 1-4). One pass over the
// file, inside a transaction, decides for every record whether it is created, updated (only the
// fields that differ) or unchanged, and finds every error. The dry run keeps only the errors
// and counts; the commit runs the same plan again in its own transaction and then its writes,
// so data that changed after the dry run is caught.
//
//  - Customers match by external ID, else GSTIN plus legal name, else legal name; more than one
//    match is an error for review, never a guess (Q-M2-4). Sites match by name within the
//    customer, contacts by email or phone.
//  - Machines match by external ID, else by manufacturer and serial (the database keeps that
//    unique). Owner, operator, model and servicing distributor are changed in MachineCare, not
//    by import; dates, site, commercial references and newer operating hours are imported.
//  - A distributor user imports only into their own scope: their customers, and machines
//    registered by their distributor while pending or rejected (new ones wait for approval).

export interface RowError {
  row: number;
  field: string | null;
  code: ImportErrorCode;
  message: string;
}

type Write = (tx: Tx, actor: Actor) => Promise<void>;

export interface ImportPlan {
  errors: RowError[];
  warnings: string[];
  counts: { create: number; update: number; unchanged: number };
  writes: Write[];
}

const email = z.email();

interface Address {
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
}

/** An address from the columns given; null when every one is empty. */
function addressFrom(v: Record<string, string>, prefix: string, withLine2 = true) {
  const fields: Address = {
    ...(v[`${prefix}_line1`] && { line1: v[`${prefix}_line1`] }),
    ...(withLine2 && v[`${prefix}_line2`] && { line2: v[`${prefix}_line2`] }),
    ...(v[`${prefix}_city`] && { city: v[`${prefix}_city`] }),
    ...(v[`${prefix}_state`] && { state: v[`${prefix}_state`] }),
    ...(v[`${prefix}_pin`] && { postalCode: v[`${prefix}_pin`] }),
    ...(v[`${prefix}_country`] && { country: v[`${prefix}_country`] }),
  };
  return Object.keys(fields).length > 0 ? fields : null;
}

/** Key-order-free comparison of two stored JSON values. */
const same = (a: unknown, b: unknown): boolean => {
  const norm = (x: unknown): string =>
    x === null || x === undefined
      ? 'null'
      : typeof x === 'object'
        ? JSON.stringify(Object.fromEntries(Object.entries(x).sort()))
        : JSON.stringify(x);
  return norm(a) === norm(b);
};

const serialKey = (s: string) => s.replace(/\s/g, '').toUpperCase();

class Errors {
  readonly list: RowError[] = [];
  add(row: number, field: string | null, code: ImportErrorCode, message?: string) {
    this.list.push({ row, field, code, message: message ?? IMPORT_ERROR_CODES[code] });
  }
  /** Whether the row has any error so far. */
  has(row: number) {
    return this.list.some((e) => e.row === row);
  }
}

export class ImportPlanner {
  constructor(
    private readonly customers: CustomersService,
    private readonly catalogue: CatalogueService,
    private readonly machines: MachinesService,
  ) {}

  async plan(
    tx: Tx,
    scope: CallerScope,
    kind: ImportKind,
    file: { header: string[]; rows: CsvRow[] },
    dateFormat: string,
  ): Promise<ImportPlan> {
    const errors = new Errors();
    const known: readonly string[] = kind === 'customers' ? CUSTOMER_COLUMNS : MACHINE_COLUMNS;
    const required: readonly string[] = kind === 'customers' ? CUSTOMER_REQUIRED : MACHINE_REQUIRED;
    for (const column of file.header) {
      if (!known.includes(column)) {
        errors.add(1, column, 'unknown_column', `MachineCare does not know the column "${column}"`);
      }
    }
    for (const column of required) {
      if (!file.header.includes(column)) {
        errors.add(1, column, 'missing_column', `The column "${column}" is required`);
      }
    }
    const empty = {
      errors: errors.list,
      warnings: [],
      counts: { create: 0, update: 0, unchanged: 0 },
      writes: [],
    };
    if (errors.list.length > 0) return empty;
    const rows = file.rows.filter((r) => {
      if (r.columnCount !== file.header.length) {
        errors.add(
          r.number,
          null,
          'wrong_columns',
          `The row has ${r.columnCount} values; the first row has ${file.header.length} columns`,
        );
        return false;
      }
      return true;
    });
    const plan =
      kind === 'customers'
        ? await this.planCustomers(tx, scope, rows, errors)
        : await this.planMachines(tx, scope, rows, errors, dateFormat);
    return { ...plan, errors: errors.list.sort((a, b) => a.row - b.row) };
  }

  // --- customers -------------------------------------------------------------------------------

  private async planCustomers(tx: Tx, scope: CallerScope, rows: CsvRow[], errors: Errors) {
    const warnings: string[] = [];
    const counts = { create: 0, update: 0, unchanged: 0 };
    const writes: Write[] = [];
    // One customer per key: its external ID, else GSTIN and legal name, else legal name.
    const groups = new Map<string, CsvRow[]>();
    for (const r of rows) {
      const v = r.values;
      const sys = v['external_system'] ?? '';
      const ext = v['external_id'] ?? '';
      if (Boolean(sys) !== Boolean(ext)) {
        errors.add(
          r.number,
          sys ? 'external_id' : 'external_system',
          'required',
          'Give both the external system and the external ID, or neither',
        );
      }
      if (sys && !/^[a-z][a-z0-9_]{0,39}$/.test(sys.toLowerCase())) {
        errors.add(
          r.number,
          'external_system',
          'invalid_format',
          'Lower-case letters, digits and _, starting with a letter',
        );
      }
      if (!v['legal_name']) errors.add(r.number, 'legal_name', 'required');
      if ((v['legal_name'] ?? '').length > 300) errors.add(r.number, 'legal_name', 'too_long');
      if (!v['site_name']) errors.add(r.number, 'site_name', 'required');
      if (v['gstin'] && !gstinSchema.safeParse(v['gstin']).success) {
        errors.add(r.number, 'gstin', 'invalid_gstin');
      }
      if (v['contact_name']) {
        if (!v['contact_email'] && !v['contact_phone']) {
          errors.add(
            r.number,
            'contact_email',
            'required',
            'Give the contact an email address or a phone number',
          );
        }
        if (v['contact_email'] && !email.safeParse(v['contact_email']).success) {
          errors.add(r.number, 'contact_email', 'invalid_email');
        }
        if (v['contact_phone'] && !contactPhone.safeParse(v['contact_phone']).success) {
          errors.add(r.number, 'contact_phone', 'invalid_phone');
        }
      } else if (v['contact_email'] || v['contact_phone'] || v['contact_role']) {
        errors.add(r.number, 'contact_name', 'required', 'Give the contact a name');
      }
      const gst = v['gstin'] ? (gstinSchema.safeParse(v['gstin']).data ?? '') : '';
      const key =
        sys && ext
          ? `x:${sys.toLowerCase()}:${ext}`
          : gst
            ? `g:${gst}:${(v['legal_name'] ?? '').toLowerCase()}`
            : `n:${(v['legal_name'] ?? '').toLowerCase()}`;
      groups.set(key, [...(groups.get(key) ?? []), r]);
    }
    const claimed = new Map<string, number>();
    for (const group of groups.values()) {
      const first = group[0];
      if (!first || group.some((r) => errors.has(r.number))) continue;
      const v = first.values;
      // The customer's own columns must agree on every row of the group.
      const customerColumns = [
        'legal_name',
        'display_name',
        'gstin',
        'billing_line1',
        'billing_line2',
        'billing_city',
        'billing_state',
        'billing_pin',
        'billing_country',
      ];
      let consistent = true;
      for (const r of group.slice(1)) {
        const differing = customerColumns.find((c) => (r.values[c] ?? '') !== (v[c] ?? ''));
        if (differing) {
          errors.add(
            r.number,
            differing,
            'conflicting_values',
            `This row's ${differing} differs from row ${first.number} for the same customer`,
          );
          consistent = false;
        }
      }
      // Sites: one per name; contacts: one per email or phone.
      const sites = new Map<string, CsvRow>();
      const contacts = new Map<string, CsvRow>();
      for (const r of group) {
        const name = (r.values['site_name'] ?? '').toLowerCase();
        const earlier = sites.get(name);
        const siteCols = [
          'site_line1',
          'site_city',
          'site_state',
          'site_pin',
          'site_access_instructions',
        ];
        if (earlier) {
          const differing = siteCols.find((c) => (r.values[c] ?? '') !== (earlier.values[c] ?? ''));
          if (differing) {
            errors.add(
              r.number,
              differing,
              'conflicting_values',
              `The site differs from row ${earlier.number}`,
            );
            consistent = false;
          }
        } else sites.set(name, r);
        if (r.values['contact_name']) {
          const contactKey = (
            r.values['contact_email'] ||
            r.values['contact_phone'] ||
            ''
          ).toLowerCase();
          if (contacts.has(contactKey)) {
            errors.add(
              r.number,
              'contact_email',
              'duplicate_in_file',
              `The same contact is already on row ${contacts.get(contactKey)?.number}`,
            );
            consistent = false;
          } else contacts.set(contactKey, r);
        }
      }
      if (!consistent) continue;
      const sys = (v['external_system'] ?? '').toLowerCase() || null;
      const ext = v['external_id'] || null;
      const taxId = v['gstin'] ? (gstinSchema.safeParse(v['gstin']).data ?? null) : null;
      const legalName = v['legal_name'] ?? '';
      const billing = addressFrom(v, 'billing');
      const siteInput = (r: CsvRow) => ({
        id: randomUUID(),
        name: r.values['site_name'] ?? '',
        address: addressFrom(r.values, 'site', false),
        ...(r.values['site_access_instructions'] && {
          accessInstructions: r.values['site_access_instructions'],
        }),
      });
      const contactInput = (r: CsvRow, siteId: string | null) => ({
        id: randomUUID(),
        siteId,
        name: r.values['contact_name'] ?? '',
        email: r.values['contact_email'] || null,
        phone: r.values['contact_phone']
          ? (contactPhone.safeParse(r.values['contact_phone']).data ?? null)
          : null,
        role: r.values['contact_role'] || null,
      });
      const matches = await this.customers.importMatches(tx, {
        system: sys,
        externalId: ext,
        gstin: taxId,
        legalName,
      });
      if (matches.length > 1) {
        errors.add(
          first.number,
          'legal_name',
          'ambiguous_customer',
          `${matches.length} customers match "${legalName}"; give an external ID, or review the customers`,
        );
        continue;
      }
      const match = matches[0];
      if (match) {
        const earlierRow = claimed.get(match);
        if (earlierRow !== undefined) {
          errors.add(
            first.number,
            'legal_name',
            'duplicate_in_file',
            `Row ${earlierRow} is already this customer`,
          );
          continue;
        }
        claimed.set(match, first.number);
        if ((await this.customers.importAccess(tx, scope, match)) !== 'change') {
          errors.add(
            first.number,
            'legal_name',
            'out_of_scope',
            'This customer is outside what you may change',
          );
          continue;
        }
        const now = await this.customers.importSnapshot(tx, match);
        if (!now.customer) continue;
        const current = now.customer;
        const nextName = v['display_name'] || current.display_name;
        const nextTax = taxId ?? current.tax_id;
        const nextBilling = billing ?? current.billing_address;
        const changes: Write[] = [];
        if (
          nextName !== current.display_name ||
          nextTax !== current.tax_id ||
          !same(nextBilling, current.billing_address)
        ) {
          changes.push((t, actor) =>
            this.customers.importUpdate(t, actor, match, {
              displayName: nextName,
              taxId: nextTax,
              billingAddress: nextBilling,
            }),
          );
        }
        if (
          sys &&
          ext &&
          !(await this.customers.importMatches(tx, { system: sys, externalId: ext })).includes(
            match,
          )
        ) {
          changes.push((t, actor) => this.customers.importExternalId(t, actor, match, sys, ext));
        }
        const siteIds = new Map(now.sites.map((s) => [s.name.toLowerCase(), s]));
        const newSites = new Map<string, string>();
        for (const [name, r] of sites) {
          const existing = siteIds.get(name);
          if (!existing) {
            const site = siteInput(r);
            newSites.set(name, site.id);
            changes.push((t, actor) => this.customers.importSite(t, actor, match, site));
          } else {
            const address = addressFrom(r.values, 'site', false) ?? existing.address;
            const access = r.values['site_access_instructions'] || existing.access_instructions;
            if (!same(address, existing.address) || access !== existing.access_instructions) {
              changes.push((t, actor) =>
                this.customers.importSiteUpdate(t, actor, match, existing.id, {
                  address,
                  accessInstructions: access,
                }),
              );
            }
          }
        }
        for (const r of contacts.values()) {
          const mail = (r.values['contact_email'] ?? '').toLowerCase();
          const phone = r.values['contact_phone']
            ? (contactPhone.safeParse(r.values['contact_phone']).data ?? '')
            : '';
          const known = now.contacts.some(
            (c) =>
              (mail !== '' && (c.email ?? '').toLowerCase() === mail) ||
              (phone !== '' && c.phone === phone),
          );
          if (!known) {
            const name = (r.values['site_name'] ?? '').toLowerCase();
            const siteId = siteIds.get(name)?.id ?? newSites.get(name) ?? null;
            const contact = contactInput(r, siteId);
            changes.push((t, actor) => this.customers.importContact(t, actor, match, contact));
          }
        }
        if (changes.length === 0) counts.unchanged += 1;
        else {
          counts.update += 1;
          writes.push(async (t, actor) => {
            for (const change of changes) await change(t, actor);
          });
        }
        continue;
      }
      // A new customer with its sites and contacts.
      const siteList = [...sites.values()].map(siteInput);
      const siteByName = new Map(siteList.map((s) => [s.name.toLowerCase(), s.id]));
      const input: NewCustomer = {
        id: randomUUID(),
        legalName,
        ...(v['display_name'] && { displayName: v['display_name'] }),
        taxId,
        billingAddress: billing,
        sites: siteList,
        contacts: [...contacts.values()].map((r) =>
          contactInput(r, siteByName.get((r.values['site_name'] ?? '').toLowerCase()) ?? null),
        ),
      };
      counts.create += 1;
      writes.push(async (t, actor) => {
        await this.customers.createIn(t, scope, actor, input);
        if (sys && ext) await this.customers.importExternalId(t, actor, input.id, sys, ext);
      });
    }
    return { warnings, counts, writes };
  }

  // --- machines --------------------------------------------------------------------------------

  private async customerFor(
    tx: Tx,
    scope: CallerScope,
    errors: Errors,
    row: number,
    field: string,
    reference: string,
  ) {
    const ids = await this.customers.importReference(tx, reference);
    if (ids.length === 0) {
      errors.add(row, field, 'unknown_customer', `No customer matches "${reference}"`);
      return undefined;
    }
    if (ids.length > 1) {
      errors.add(
        row,
        field,
        'ambiguous_customer',
        `${ids.length} customers match "${reference}"; give the customer's external ID`,
      );
      return undefined;
    }
    const id = ids[0] ?? '';
    if ((await this.customers.importAccess(tx, scope, id)) === 'none') {
      errors.add(row, field, 'out_of_scope', 'This customer is outside what you may see');
      return undefined;
    }
    const snapshot = await this.customers.importSnapshot(tx, id);
    if (snapshot.customer?.status !== 'active') {
      errors.add(row, field, 'inactive_customer');
      return undefined;
    }
    return { id, sites: snapshot.sites };
  }

  private async planMachines(
    tx: Tx,
    scope: CallerScope,
    rows: CsvRow[],
    errors: Errors,
    dateFormat: string,
  ) {
    const warnings: string[] = [];
    const counts = { create: 0, update: 0, unchanged: 0 };
    const writes: Write[] = [];
    const seen = new Map<string, number>();
    const hours = await this.catalogue.operatingHours(tx);
    for (const r of rows) {
      const v = r.values;
      const n = r.number;
      const sys = (v['external_system'] ?? '').toLowerCase() || null;
      const ext = v['external_id'] || null;
      if (Boolean(sys) !== Boolean(ext)) {
        errors.add(
          n,
          sys ? 'external_id' : 'external_system',
          'required',
          'Give both the external system and the external ID, or neither',
        );
      }
      if (!v['model']) errors.add(n, 'model', 'required');
      if (!v['owner_customer']) errors.add(n, 'owner_customer', 'required');
      if (!v['site_name']) errors.add(n, 'site_name', 'required');
      const serial = v['serial_number'] || null;
      const reason = v['serial_missing_reason'] || null;
      if (!serial && !reason) {
        errors.add(
          n,
          'serial_number',
          'required',
          'Give the serial number, or the reason there is none',
        );
      }
      if (serial && reason) {
        errors.add(
          n,
          'serial_missing_reason',
          'conflicting_values',
          'Give the serial number or the reason there is none, not both',
        );
      }
      const dates: Record<string, string | null> = {};
      for (const column of ['manufacture_date', 'delivery_date', 'installation_date']) {
        const raw = v[column] ?? '';
        const parsed = raw ? parseDate(raw, dateFormat) : null;
        if (parsed === undefined) {
          errors.add(
            n,
            column,
            'invalid_date',
            `"${raw}" is not a date in your company's format (${dateFormat})`,
          );
        }
        dates[column] = parsed ?? null;
      }
      const hoursValue = v['operating_hours'] ? Number(v['operating_hours']) : null;
      if (hoursValue !== null && (!Number.isFinite(hoursValue) || hoursValue < 0)) {
        errors.add(n, 'operating_hours', 'invalid_number');
      }
      const manufacturerId = await this.catalogue.importManufacturer(tx, v['manufacturer'] || null);
      if (!manufacturerId)
        errors.add(
          n,
          'manufacturer',
          'unknown_manufacturer',
          `No manufacturer is called "${v['manufacturer']}"`,
        );
      // Duplicates in the file, by external ID and by manufacturer and serial.
      for (const key of [
        sys && ext ? `x:${sys}:${ext}` : null,
        manufacturerId && serial ? `s:${manufacturerId}:${serialKey(serial)}` : null,
      ]) {
        if (!key) continue;
        const earlier = seen.get(key);
        if (earlier !== undefined)
          errors.add(
            n,
            key.startsWith('x') ? 'external_id' : 'serial_number',
            'duplicate_in_file',
            `The same machine is already on row ${earlier}`,
          );
        else seen.set(key, n);
      }
      if (errors.has(n) || !manufacturerId) continue;
      const models = await this.catalogue.importModels(
        tx,
        manufacturerId,
        v['model'] ?? '',
        v['variant'] || null,
      );
      if (models.length === 0) {
        errors.add(
          n,
          'model',
          'unknown_model',
          `The catalogue has no model "${v['model']}" for this manufacturer`,
        );
        continue;
      }
      if (models.length > 1) {
        errors.add(n, 'variant', 'ambiguous_model');
        continue;
      }
      const modelId = models[0] ?? '';
      const owner = await this.customerFor(
        tx,
        scope,
        errors,
        n,
        'owner_customer',
        v['owner_customer'] ?? '',
      );
      const operator = v['operator_customer']
        ? await this.customerFor(tx, scope, errors, n, 'operator_customer', v['operator_customer'])
        : null;
      if (!owner || operator === undefined) continue;
      if (operator && operator.id === owner.id) {
        errors.add(
          n,
          'operator_customer',
          'conflicting_values',
          'The operator must be another customer',
        );
        continue;
      }
      const siteName = (v['site_name'] ?? '').toLowerCase();
      const site =
        owner.sites.find((s) => s.name.toLowerCase() === siteName && s.status === 'active') ??
        operator?.sites.find((s) => s.name.toLowerCase() === siteName && s.status === 'active');
      if (!site) {
        errors.add(
          n,
          'site_name',
          'unknown_site',
          `The owner has no active site called "${v['site_name']}"`,
        );
        continue;
      }
      const siteCustomerId = owner.sites.some((s) => s.id === site.id)
        ? owner.id
        : (operator?.id ?? owner.id);
      let distributorId: string | null = null;
      if (v['distributor']) {
        const found = await this.machines.importDistributor(tx, v['distributor']);
        if (!found) {
          errors.add(
            n,
            'distributor',
            'unknown_distributor',
            `No active distributor is called "${v['distributor']}"`,
          );
          continue;
        }
        if (scope.distributorId !== null && found !== scope.distributorId) {
          errors.add(
            n,
            'distributor',
            'out_of_scope',
            'You can import only machines your own distributor services',
          );
          continue;
        }
        distributorId = found;
      }
      const match = await this.machines.importMatch(tx, {
        system: sys,
        externalId: ext,
        manufacturerId,
        serial,
      });
      if (match.byExternal && match.bySerial && match.byExternal !== match.bySerial) {
        errors.add(n, 'serial_number', 'serial_taken_by_other_machine');
        continue;
      }
      const existingId = match.byExternal ?? match.bySerial;
      if (existingId) {
        const now = await this.machines.importSnapshot(tx, scope, existingId);
        if (!now || !now.visible) {
          errors.add(n, null, 'out_of_scope', 'This machine is outside what you may see');
          continue;
        }
        const differs = (field: string, what: string) =>
          errors.add(
            n,
            field,
            'changed_in_machinecare',
            `${what} is changed in MachineCare, not by import`,
          );
        if (now.modelId !== modelId) differs('model', 'The model');
        if (now.customerId !== owner.id) differs('owner_customer', 'The owner');
        if (v['operator_customer'] && now.operatorId !== (operator?.id ?? null))
          differs('operator_customer', 'The operator');
        if (v['distributor'] && now.servicingDistributorId !== distributorId)
          differs('distributor', 'The servicing distributor');
        if (serial && now.serial && serialKey(now.serial) !== serialKey(serial))
          differs('serial_number', 'The serial number');
        if (errors.has(n)) continue;
        const next = {
          siteId: site.id,
          siteCustomerId,
          manufactureDate: dates['manufacture_date'] ?? now.manufactureDate,
          deliveryDate: dates['delivery_date'] ?? now.deliveryDate,
          installationDate: dates['installation_date'] ?? now.installationDate,
          commercialRefs: v['commercial_refs'] || now.commercialRefs,
        };
        const changes: Write[] = [];
        if (
          next.siteId !== now.siteId ||
          next.manufactureDate !== now.manufactureDate ||
          next.deliveryDate !== now.deliveryDate ||
          next.installationDate !== now.installationDate ||
          next.commercialRefs !== now.commercialRefs
        ) {
          changes.push((t, actor) => this.machines.importUpdate(t, actor, existingId, next));
        }
        if (sys && ext && !match.byExternal) {
          changes.push((t, actor) =>
            this.machines.importExternalId(t, actor, existingId, sys, ext),
          );
        }
        if (hoursValue !== null && hours) {
          const latest = await this.machines.latestAccepted(tx, existingId, hours.id);
          if (latest !== undefined && hoursValue < latest) {
            errors.add(
              n,
              'operating_hours',
              'conflicting_values',
              `Lower than the machine's latest accepted reading of ${latest}; record it in MachineCare so it is reviewed`,
            );
            continue;
          }
          if (latest === undefined || hoursValue > latest) {
            changes.push((t, actor) =>
              this.machines.importReading(
                t,
                actor,
                { id: existingId, customerId: owner.id },
                hours,
                hoursValue,
              ),
            );
          }
        }
        if (changes.length === 0) {
          counts.unchanged += 1;
          continue;
        }
        if (
          !now.mayChange ||
          now.lifecycleStatus === 'retired' ||
          now.lifecycleStatus === 'replaced'
        ) {
          errors.add(n, null, 'out_of_scope', 'You cannot change this machine');
          continue;
        }
        counts.update += 1;
        writes.push(async (t, actor) => {
          for (const change of changes) await change(t, actor);
        });
        continue;
      }
      if (!serial && !(sys && ext)) {
        warnings.push(
          `Row ${n}: without a serial number or external ID, importing this file again would add the machine again. Add an external ID.`,
        );
      }
      const input: NewMachine = {
        id: randomUUID(),
        modelId,
        serial,
        serialMissingReason: serial ? null : reason,
        customerId: owner.id,
        operatorCustomerId: operator?.id ?? null,
        siteId: site.id,
        payingCustomer: 'owner',
        manufactureDate: dates['manufacture_date'] ?? null,
        deliveryDate: dates['delivery_date'] ?? null,
        installationDate: dates['installation_date'] ?? null,
        commercialRefs: v['commercial_refs'] || null,
        ...(scope.distributorId === null && { servicingDistributorId: distributorId }),
      };
      counts.create += 1;
      writes.push(async (t, actor) => {
        await this.machines.insertMachine(t, scope, actor, input);
        if (sys && ext) await this.machines.importExternalId(t, actor, input.id, sys, ext);
        if (hoursValue !== null && hours) {
          await this.machines.importReading(
            t,
            actor,
            { id: input.id, customerId: owner.id },
            hours,
            hoursValue,
          );
        }
      });
    }
    return { warnings, counts, writes };
  }
}

import { api } from '../access/api';

// Types and helpers for the customer screens (M2-4). The API checks every value and the
// caller's scope again.

export interface Address {
  line1?: string;
  line2?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  country?: string;
}

export interface CustomerSummary {
  id: string;
  legal_name: string;
  display_name: string;
  tax_id: string | null;
  status: string;
  city: string | null;
  sites: number;
  created_by_distributor: string | null;
}

export interface Site {
  id: string;
  name: string;
  address: Address | null;
  timezone: string | null;
  operating_hours: { text?: string } | null;
  access_instructions: string | null;
  status: string;
  version: number;
}

export interface Contact {
  id: string;
  site_id: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  role: string | null;
  consent_at: string | null;
  status: string;
  version: number;
}

export interface Relationship {
  id: string;
  kind: 'owner' | 'operator' | 'dealer' | 'service_provider';
  related_customer_id: string | null;
  related_customer_name: string | null;
  distributor_id: string | null;
  distributor_name: string | null;
}

export interface CustomerDetail {
  id: string;
  legal_name: string;
  display_name: string;
  tax_id: string | null;
  billing_address: Address | null;
  status: string;
  consent_at: string | null;
  version: number;
  created_by_distributor: string | null;
  sites: Site[];
  contacts: Contact[];
  relationships: Relationship[];
  externalIds: { system: string; external_id: string }[];
  sameGstinCount: number;
  canChange: boolean;
}

export const RELATIONSHIP_LABEL: Record<Relationship['kind'], string> = {
  owner: 'Owner',
  operator: 'Operator',
  dealer: 'Dealer',
  service_provider: 'Service provider',
};

/** "Line 1, City PIN": an address on one line; empty parts left out. */
export function addressLine(a: Address | null | undefined): string {
  if (!a) return '';
  return [a.line1, a.line2, [a.city, a.postalCode].filter(Boolean).join(' '), a.state]
    .filter(Boolean)
    .join(', ');
}

/** An address object with the empty fields left out, or null when nothing was typed. */
export function addressOf(fields: Address): Address | null {
  const entries = Object.entries(fields)
    .map(([k, v]) => [k, (v ?? '').trim()] as const)
    .filter(([, v]) => v !== '');
  return entries.length > 0 ? (Object.fromEntries(entries) as Address) : null;
}

/** D-077: how many other customers already use a GSTIN (a warning, never a block). */
export async function gstinUsers(gstin: string, exceptId?: string): Promise<number> {
  const value = gstin.replace(/\s/g, '').toUpperCase();
  if (!/^[0-9A-Z]{15}$/.test(value)) return 0;
  const query = new URLSearchParams({ gstin: value, ...(exceptId !== undefined && { exceptId }) });
  const result = await api<{ count: number }>('GET', `/customers/gstin-check?${query.toString()}`);
  return result.count;
}

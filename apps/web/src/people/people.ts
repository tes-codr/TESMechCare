import type { Me } from '../access/api';

// Types and helpers for the people and organisation screens (M1-11). The API checks every
// value and every permission again.

export type PersonState =
  | 'not_invited'
  | 'invitation_sent'
  | 'invitation_expired'
  | 'invitation_cancelled'
  | 'active'
  | 'suspended';

export interface Person {
  id: string;
  displayName: string;
  contactEmail: string;
  contactPhone: string | null;
  kind: 'staff' | 'distributor';
  distributor: { id: string; name: string } | null;
  roles: string[];
  state: PersonState;
  invitationExpiresAt: string | null;
  version: number;
  createdAt: string;
}

export interface PeoplePage {
  items: Person[];
  total: number;
  page: number;
  pageSize: number;
}

export interface Distributor {
  id: string;
  name: string;
  status: 'active' | 'inactive';
  contact: { person?: string; email?: string; phone?: string; city?: string } | null;
  version: number;
  people: number;
}

export const STATE_OPTIONS: { value: string; label: string }[] = [
  { value: '', label: 'Any state' },
  { value: 'not_invited', label: 'Not invited' },
  { value: 'invitation_sent', label: 'Invitation sent' },
  { value: 'invitation_expired', label: 'Invitation expired' },
  { value: 'invitation_cancelled', label: 'Invitation cancelled' },
  { value: 'active', label: 'Active' },
  { value: 'suspended', label: 'Suspended' },
];

/** The person's own kind of membership in the current organisation. */
export function myKind(me: Me): 'staff' | 'distributor' | undefined {
  return me.memberships.find((m) => m.membershipId === me.session.membershipId)?.kind;
}

/** Not joined yet: no account, so no suspending; the invitation can be (re)sent. */
export const isInvited = (p: Person) =>
  p.state === 'not_invited' || p.state.startsWith('invitation_');

/** A phone typed with spaces is fine; the API stores it as +91… (E.164). */
export const DEFAULT_PHONE = '+91 ';

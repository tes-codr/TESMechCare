import { Group, SimpleGrid, Stack } from '@mantine/core';
import { ROLE_LABEL } from '../access/roles';
import { BodyText, Button, Panel, SelectField, TextField } from '../components';
import { V1_MODULE_OPTIONS } from '../platform/tenants';

// One audit list for the tenant Audit log and the TES admin screens (M1-12): plain action
// names, people's and records' names, times in the given time zone, filters for date, person
// and action, and paging. Read only: no edit, delete or export.

export interface AuditEntry {
  id: string;
  at: string;
  actor: { id: string | null; name: string };
  action: string;
  entity: { type: string; name: string | null } | null;
  reason: string | null;
  before: unknown;
  after: unknown;
  tenant?: { id: string; name: string } | null;
}

export interface AuditPage {
  items: AuditEntry[];
  total: number;
  page: number;
  pageSize: number;
  timeZone: string;
  actors: { id: string; name: string }[];
  actions: string[];
}

export interface AuditFilters {
  from: string;
  to: string;
  actor: string;
  action: string;
  page: number;
}

export const NO_FILTERS: AuditFilters = { from: '', to: '', actor: '', action: '', page: 1 };

const ACTION_LABEL: Record<string, string> = {
  'audit.read': 'TES read this audit log',
  'auth.sign_in': 'Signed in',
  'auth.sign_in_refused': 'Sign-in refused',
  'auth.sign_in_locked': 'Sign-in paused after failed attempts',
  'auth.sign_out': 'Signed out',
  'auth.switch_tenant': 'Switched organisation',
  'auth.reauthenticate': 'Confirmed their password',
  'auth.password_change': 'Changed their password',
  'auth.password_reset': 'Reset their password',
  'auth.session_revoke': 'Signed out a device',
  'distributor.create': 'Added a distributor',
  'distributor.update': 'Changed a distributor',
  'distributor.deactivate': 'Deactivated a distributor',
  'distributor.reactivate': 'Reactivated a distributor',
  'invitation.accepted': 'Accepted an invitation',
  'invitation.cancelled': 'Cancelled an invitation',
  'invitation.sent': 'Sent an invitation',
  'membership.contact_email_change': 'Changed a contact email',
  'membership.create': 'Added a person',
  'membership.distributor_change': 'Moved a person to another distributor',
  'membership.reactivate': 'Reactivated a person',
  'membership.roles_change': 'Changed a person’s roles',
  'membership.suspend': 'Suspended a person',
  'membership.update': 'Changed a person’s details',
  'org_unit.create': 'Added an org unit',
  'org_unit.update': 'Changed an org unit',
  'platform_settings.update': 'Changed platform settings',
  'team.create': 'Added a team',
  'team.members_change': 'Changed a team’s members',
  'team.update': 'Changed a team',
  'tenant.activate': 'Activated the organisation',
  'tenant.create': 'Created the organisation',
  'tenant.first_admin_invited': 'Invited the first administrator',
  'tenant.first_admin_reinvited': 'Invited the first administrator again',
  'tenant.profile_update': 'Changed the company profile',
  'tenant.suspend': 'Suspended the organisation',
  'tenant_module.activate': 'Turned a module on',
  'tenant_module.deactivate': 'Turned a module off',
  'tenant_settings.update': 'Changed organisation settings',
};

/** A plain name for an action; an unknown one is turned into words, never shown as a code. */
export function actionLabel(action: string): string {
  if (Object.hasOwn(ACTION_LABEL, action)) return ACTION_LABEL[action] ?? action;
  const words = action.replace(/[._]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const FIELD_LABEL: Record<string, string> = {
  status: 'Status',
  roles: 'Roles',
  display_name: 'Name',
  contact_email: 'Contact email',
  contact_phone: 'Phone',
  distributor: 'Distributor',
  name: 'Name',
  module: 'Module',
  state: 'State',
};

/** Role and module codes in words; other values as they are. */
function word(value: unknown): string {
  const text = String(value);
  return ROLE_LABEL[text] ?? V1_MODULE_OPTIONS.find((m) => m.code === text)?.name ?? text;
}

function show(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (Array.isArray(value)) return value.length === 0 ? '—' : value.map(word).join(', ');
  if (typeof value === 'object') return '…';
  return word(value);
}

/** "Status: active → suspended" lines for the simple fields that changed. */
function changes(before: unknown, after: unknown): string[] {
  const b = (before && typeof before === 'object' ? before : {}) as Record<string, unknown>;
  const a = (after && typeof after === 'object' ? after : {}) as Record<string, unknown>;
  return Object.keys(a)
    .filter((k) => Object.hasOwn(FIELD_LABEL, k) && JSON.stringify(a[k]) !== JSON.stringify(b[k]))
    .map((k) =>
      k in b
        ? `${FIELD_LABEL[k]}: ${show(b[k])} → ${show(a[k])}`
        : `${FIELD_LABEL[k]}: ${show(a[k])}`,
    );
}

export function formatTime(iso: string, timeZone: string): string {
  return new Date(iso).toLocaleString('en-IN', {
    timeZone,
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

export function AuditList({
  page,
  filters,
  onFilters,
  showTenant = false,
}: {
  page: AuditPage | undefined;
  filters: AuditFilters;
  onFilters: (f: AuditFilters) => void;
  showTenant?: boolean;
}) {
  const set = (key: keyof AuditFilters) => (value: string) =>
    onFilters({ ...filters, [key]: value, page: 1 });
  const first = page ? (page.page - 1) * page.pageSize + 1 : 0;
  const last = page ? Math.min(page.total, page.page * page.pageSize) : 0;
  return (
    <Stack gap="md">
      <Panel>
        <SimpleGrid cols={{ base: 1, sm: 2, md: 4 }}>
          <TextField
            label="From"
            name="from"
            type="date"
            value={filters.from}
            onChange={set('from')}
          />
          <TextField label="To" name="to" type="date" value={filters.to} onChange={set('to')} />
          <SelectField
            label="Person"
            name="actor"
            value={filters.actor}
            onChange={set('actor')}
            options={[
              { value: '', label: 'Anyone' },
              ...(page?.actors ?? []).map((a) => ({ value: a.id, label: a.name })),
            ]}
          />
          <SelectField
            label="Action"
            name="action"
            value={filters.action}
            onChange={set('action')}
            options={[
              { value: '', label: 'Any action' },
              ...(page?.actions ?? [])
                .map((a) => ({ value: a, label: actionLabel(a) }))
                .sort((x, y) => x.label.localeCompare(y.label)),
            ]}
          />
        </SimpleGrid>
        {page !== undefined && (
          <BodyText dimmed size="sm">{`Times are shown in ${page.timeZone}.`}</BodyText>
        )}
      </Panel>
      {page === undefined && <BodyText dimmed>Loading…</BodyText>}
      {page?.items.length === 0 && (
        <Panel>
          <BodyText>Nothing matches. Change the dates or filters.</BodyText>
        </Panel>
      )}
      <Stack gap="xs" component="ul" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
        {page?.items.map((e) => (
          <li key={e.id} data-action={e.action}>
            <Panel>
              <Stack gap={2}>
                <Group justify="space-between" wrap="wrap" gap="xs">
                  <BodyText>{`${e.actor.name} · ${actionLabel(e.action)}${e.entity?.name ? `: ${e.entity.name}` : ''}`}</BodyText>
                  <BodyText dimmed size="sm">
                    {formatTime(e.at, page.timeZone)}
                  </BodyText>
                </Group>
                {showTenant && e.tenant && (
                  <BodyText dimmed size="sm">{`Organisation: ${e.tenant.name}`}</BodyText>
                )}
                {e.reason !== null && <BodyText size="sm">{`Reason: ${e.reason}`}</BodyText>}
                {changes(e.before, e.after).map((line) => (
                  <BodyText key={line} dimmed size="sm">
                    {line}
                  </BodyText>
                ))}
              </Stack>
            </Panel>
          </li>
        ))}
      </Stack>
      {page !== undefined && page.total > 0 && (
        <Group justify="space-between">
          <BodyText dimmed size="sm">{`Showing ${first}–${last} of ${page.total}`}</BodyText>
          <Group gap="xs">
            <Button
              variant="secondary"
              disabled={filters.page <= 1}
              onClick={() => onFilters({ ...filters, page: filters.page - 1 })}
            >
              Previous
            </Button>
            <Button
              variant="secondary"
              disabled={last >= page.total}
              onClick={() => onFilters({ ...filters, page: filters.page + 1 })}
            >
              Next
            </Button>
          </Group>
        </Group>
      )}
    </Stack>
  );
}

/** The filters as query values for the API. */
export function filterQuery(f: AuditFilters, pageSize = 25): Record<string, string | number> {
  return {
    page: f.page,
    pageSize,
    ...(f.from !== '' && { from: f.from }),
    ...(f.to !== '' && { to: f.to }),
    ...(f.actor !== '' && { actor: f.actor }),
    ...(f.action !== '' && { action: f.action }),
  };
}

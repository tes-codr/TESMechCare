import type { z } from 'zod';
import type { AuditService } from '../../common/audit/audit.service.js';
import type { AuthServiceOptions, RequestAuth } from '../../common/auth/auth.service.js';
import type { Tx } from '../../common/db/prisma.js';
import { withTenant } from '../../common/db/transactions.js';
import { AppError } from '../../common/errors/app-error.js';
import { tenantAccess } from './membership-scope.js';
import type {
  distributorPatchSchema,
  newDistributorSchema,
  newOrgUnitSchema,
  newTeamSchema,
  orgUnitPatchSchema,
  teamMembersSchema,
  teamPatchSchema,
} from './people-schemas.js';

// Distributors, teams and org units of a tenant (M1-11, BRD 5, D-002). Only the tenant admin
// creates or edits them (permissions distributors.manage, teams.manage, org_units.manage,
// checked by the endpoints; rule 7). Rule 8: deactivating a distributor changes no membership;
// its users lose access to this tenant at their next request (the session step reads the
// distributor's status), and reactivating restores it. Rule 9: an org unit cannot be placed
// under itself or one of its own children (checked under a per-tenant lock). Every change is
// audited. Creating uses an ID sent by the browser, so a repeated request adds nothing.

type Actor = { tenantId: string; userId: string; requestId: string };

function actorOf(auth: RequestAuth, requestId: string): Actor {
  return { tenantId: tenantAccess(auth).tenantId, userId: auth.userId, requestId };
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

export class OrganisationService {
  constructor(
    private readonly options: AuthServiceOptions,
    private readonly audit: AuditService,
  ) {}

  private run<T>(auth: RequestAuth, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return withTenant(this.options.app, tenantAccess(auth).tenantId, fn);
  }

  private record(tx: Tx, actor: Actor, change: Parameters<AuditService['record']>[2]) {
    return this.audit.record(tx, { ...actor, kind: 'user' }, change);
  }

  // --- distributors ---------------------------------------------------------------------------

  listDistributors(auth: RequestAuth) {
    return this.run(auth, async (tx) => {
      const rows = await tx.$queryRaw<
        {
          id: string;
          name: string;
          status: string;
          contact: unknown;
          version: number;
          people: number;
        }[]
      >`
        SELECT d.id::text AS id, d.name, d.status, d.contact, d.version,
               (SELECT count(*)::int FROM app.memberships m
                WHERE m.distributor_id = d.id AND m.status = 'active') AS people
        FROM app.distributors d ORDER BY d.name, d.id`;
      return rows.map((r) => ({ ...r, contact: r.contact ?? null }));
    });
  }

  createDistributor(
    auth: RequestAuth,
    input: z.infer<typeof newDistributorSchema>,
    requestId: string,
  ) {
    const actor = actorOf(auth, requestId);
    return this.run(auth, async (tx) => {
      const inserted = await tx.$executeRaw`
        INSERT INTO app.distributors (id, tenant_id, name, contact, created_by)
        VALUES (${input.id}::uuid, ${actor.tenantId}::uuid, ${input.name},
                ${input.contact ? JSON.stringify(input.contact) : null}::jsonb, ${actor.userId}::uuid)
        ON CONFLICT (id) DO NOTHING`;
      if (inserted === 0) return { id: input.id, created: false };
      await this.record(tx, actor, {
        action: 'distributor.create',
        entityType: 'distributor',
        entityId: input.id,
        after: { name: input.name },
      });
      return { id: input.id, created: true };
    });
  }

  updateDistributor(
    auth: RequestAuth,
    id: string,
    patch: z.infer<typeof distributorPatchSchema>,
    requestId: string,
  ) {
    const actor = actorOf(auth, requestId);
    return this.run(auth, async (tx) => {
      const rows = await tx.$queryRaw<
        { name: string; status: string; contact: unknown; version: number }[]
      >`
        SELECT name, status, contact, version FROM app.distributors WHERE id = ${id}::uuid FOR UPDATE`;
      const row = rows[0];
      checkVersion(row?.version, patch.version, 'Distributor');
      if (!row) throw new AppError('NOT_FOUND', 'Distributor not found');
      const status = patch.status ?? row.status;
      if (status !== row.status && !patch.reason) {
        throw new AppError('VALIDATION_FAILED', 'Give a reason', [
          { path: 'reason', message: 'Give a reason; it is kept in the audit log' },
        ]);
      }
      const next = {
        name: patch.name ?? row.name,
        contact: patch.contact === undefined ? (row.contact ?? null) : patch.contact,
        status,
      };
      await tx.$executeRaw`
        UPDATE app.distributors
        SET name = ${next.name}, contact = ${next.contact === null ? null : JSON.stringify(next.contact)}::jsonb,
            status = ${next.status}, updated_at = now(), version = version + 1
        WHERE id = ${id}::uuid`;
      await this.record(tx, actor, {
        action:
          status === row.status
            ? 'distributor.update'
            : status === 'inactive'
              ? 'distributor.deactivate'
              : 'distributor.reactivate',
        entityType: 'distributor',
        entityId: id,
        ...(patch.reason !== undefined && status !== row.status && { reason: patch.reason }),
        before: { name: row.name, status: row.status, contact: row.contact ?? null },
        after: next,
      });
      return { id, ...next, version: row.version + 1 };
    });
  }

  // --- teams ----------------------------------------------------------------------------------

  listTeams(auth: RequestAuth) {
    return this.run(
      auth,
      (tx) =>
        tx.$queryRaw<
          {
            id: string;
            name: string;
            territory: string | null;
            version: number;
            members: { id: string; name: string }[];
          }[]
        >`
        SELECT t.id::text AS id, t.name, t.territory, t.version,
               coalesce((SELECT json_agg(json_build_object('id', m.id, 'name', m.display_name)
                                         ORDER BY m.display_name)
                         FROM app.team_members tm JOIN app.memberships m ON m.id = tm.membership_id
                         WHERE tm.team_id = t.id), '[]') AS members
        FROM app.teams t ORDER BY t.name, t.id`,
    );
  }

  createTeam(auth: RequestAuth, input: z.infer<typeof newTeamSchema>, requestId: string) {
    const actor = actorOf(auth, requestId);
    return this.run(auth, async (tx) => {
      const inserted = await tx.$executeRaw`
        INSERT INTO app.teams (id, tenant_id, name, territory, created_by)
        VALUES (${input.id}::uuid, ${actor.tenantId}::uuid, ${input.name}, ${input.territory ?? null},
                ${actor.userId}::uuid)
        ON CONFLICT (id) DO NOTHING`;
      if (inserted === 0) return { id: input.id, created: false };
      await this.record(tx, actor, {
        action: 'team.create',
        entityType: 'team',
        entityId: input.id,
        after: { name: input.name, territory: input.territory ?? null },
      });
      return { id: input.id, created: true };
    });
  }

  updateTeam(
    auth: RequestAuth,
    id: string,
    patch: z.infer<typeof teamPatchSchema>,
    requestId: string,
  ) {
    const actor = actorOf(auth, requestId);
    return this.run(auth, async (tx) => {
      const rows = await tx.$queryRaw<
        { name: string; territory: string | null; version: number }[]
      >`
        SELECT name, territory, version FROM app.teams WHERE id = ${id}::uuid FOR UPDATE`;
      const row = rows[0];
      checkVersion(row?.version, patch.version, 'Team');
      if (!row) throw new AppError('NOT_FOUND', 'Team not found');
      const next = {
        name: patch.name ?? row.name,
        territory: patch.territory === undefined ? row.territory : patch.territory,
      };
      await tx.$executeRaw`
        UPDATE app.teams SET name = ${next.name}, territory = ${next.territory}, updated_at = now(),
          version = version + 1 WHERE id = ${id}::uuid`;
      await this.record(tx, actor, {
        action: 'team.update',
        entityType: 'team',
        entityId: id,
        before: { name: row.name, territory: row.territory },
        after: next,
      });
      return { id, ...next, version: row.version + 1 };
    });
  }

  /** Replaces the team's members; only staff memberships of this tenant. */
  setTeamMembers(
    auth: RequestAuth,
    id: string,
    input: z.infer<typeof teamMembersSchema>,
    requestId: string,
  ) {
    const actor = actorOf(auth, requestId);
    return this.run(auth, async (tx) => {
      const rows = await tx.$queryRaw<{ version: number }[]>`
        SELECT version FROM app.teams WHERE id = ${id}::uuid FOR UPDATE`;
      checkVersion(rows[0]?.version, input.version, 'Team');
      const wanted = [...new Set(input.membershipIds)];
      const found = await tx.$queryRaw<{ id: string }[]>`
        SELECT id::text AS id FROM app.memberships
        WHERE id = ANY(${wanted}::uuid[]) AND kind = 'staff'`;
      if (found.length !== wanted.length) throw new AppError('NOT_FOUND', 'Person not found');
      const before = (
        await tx.$queryRaw<{ id: string }[]>`
          SELECT membership_id::text AS id FROM app.team_members WHERE team_id = ${id}::uuid`
      ).map((r) => r.id);
      await tx.$executeRaw`
        DELETE FROM app.team_members
        WHERE team_id = ${id}::uuid AND NOT (membership_id = ANY(${wanted}::uuid[]))`;
      for (const membershipId of wanted.filter((m) => !before.includes(m))) {
        await tx.$executeRaw`
          INSERT INTO app.team_members (tenant_id, team_id, membership_id)
          VALUES (${actor.tenantId}::uuid, ${id}::uuid, ${membershipId}::uuid)`;
      }
      await tx.$executeRaw`
        UPDATE app.teams SET updated_at = now(), version = version + 1 WHERE id = ${id}::uuid`;
      await this.record(tx, actor, {
        action: 'team.members_change',
        entityType: 'team',
        entityId: id,
        before: { members: [...before].sort() },
        after: { members: [...wanted].sort() },
      });
      return { id, members: wanted, version: (rows[0]?.version ?? 0) + 1 };
    });
  }

  // --- org units ------------------------------------------------------------------------------

  listOrgUnits(auth: RequestAuth) {
    return this.run(
      auth,
      (tx) =>
        tx.$queryRaw<
          { id: string; name: string; type: string; parent_id: string | null; version: number }[]
        >`
        SELECT id::text AS id, name, type, parent_id::text AS parent_id, version
        FROM app.org_units ORDER BY name, id`,
    );
  }

  createOrgUnit(auth: RequestAuth, input: z.infer<typeof newOrgUnitSchema>, requestId: string) {
    const actor = actorOf(auth, requestId);
    return this.run(auth, async (tx) => {
      await this.lockOrgUnits(tx, actor.tenantId);
      if (input.parentId) await this.existingUnit(tx, input.parentId);
      const inserted = await tx.$executeRaw`
        INSERT INTO app.org_units (id, tenant_id, type, parent_id, name, created_by)
        VALUES (${input.id}::uuid, ${actor.tenantId}::uuid, ${input.type}, ${input.parentId ?? null}::uuid,
                ${input.name}, ${actor.userId}::uuid)
        ON CONFLICT (id) DO NOTHING`;
      if (inserted === 0) return { id: input.id, created: false };
      await this.record(tx, actor, {
        action: 'org_unit.create',
        entityType: 'org_unit',
        entityId: input.id,
        after: { name: input.name, type: input.type, parent_id: input.parentId ?? null },
      });
      return { id: input.id, created: true };
    });
  }

  updateOrgUnit(
    auth: RequestAuth,
    id: string,
    patch: z.infer<typeof orgUnitPatchSchema>,
    requestId: string,
  ) {
    const actor = actorOf(auth, requestId);
    return this.run(auth, async (tx) => {
      // One org-unit change at a time per tenant, so two moves cannot make a loop together.
      await this.lockOrgUnits(tx, actor.tenantId);
      const rows = await tx.$queryRaw<
        { name: string; type: string; parent_id: string | null; version: number }[]
      >`SELECT name, type, parent_id::text AS parent_id, version FROM app.org_units
        WHERE id = ${id}::uuid FOR UPDATE`;
      const row = rows[0];
      checkVersion(row?.version, patch.version, 'Org unit');
      if (!row) throw new AppError('NOT_FOUND', 'Org unit not found');
      const parentId = patch.parentId === undefined ? row.parent_id : patch.parentId;
      if (parentId !== null && parentId !== row.parent_id) {
        await this.existingUnit(tx, parentId);
        // The new parent's chain of parents must not reach this unit (rule 9).
        const loop = await tx.$queryRaw<{ found: boolean }[]>`
          WITH RECURSIVE up AS (
            SELECT id, parent_id FROM app.org_units WHERE id = ${parentId}::uuid
            UNION ALL
            SELECT o.id, o.parent_id FROM app.org_units o JOIN up ON o.id = up.parent_id
          )
          SELECT EXISTS (SELECT 1 FROM up WHERE id = ${id}::uuid) AS found`;
        if (loop[0]?.found) {
          throw new AppError(
            'CONFLICT',
            'An org unit cannot be placed under itself or under one of its own units.',
            { reason: 'cycle' },
          );
        }
      }
      const next = {
        name: patch.name ?? row.name,
        type: patch.type ?? row.type,
        parent_id: parentId,
      };
      await tx.$executeRaw`
        UPDATE app.org_units SET name = ${next.name}, type = ${next.type}, parent_id = ${parentId}::uuid,
          updated_at = now(), version = version + 1 WHERE id = ${id}::uuid`;
      await this.record(tx, actor, {
        action: 'org_unit.update',
        entityType: 'org_unit',
        entityId: id,
        before: { name: row.name, type: row.type, parent_id: row.parent_id },
        after: next,
      });
      return { id, ...next, version: row.version + 1 };
    });
  }

  private async lockOrgUnits(tx: Tx, tenantId: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`org_units:${tenantId}`}, 0))`;
  }

  private async existingUnit(tx: Tx, id: string): Promise<void> {
    const rows = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id::text AS id FROM app.org_units WHERE id = ${id}::uuid`;
    if (!rows[0]) throw new AppError('NOT_FOUND', 'Parent org unit not found');
  }
}

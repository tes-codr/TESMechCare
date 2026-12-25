# M2-7 plan: ownership, operator, distributor, replace and retire

Approved 23-Dec-2026 with the answers in section 9. Branch `m2-7-ownership`, from `m2-6-machines`.
Requirements: FR-MCH-003 (V1), FR-MCH-007 (V1), D-020, D-026, D-051, D-077; the owner's M2-7
rules 1 to 8.

## 1. Schema: no change

Everything fits the M2 schema (D-077) and its grants:

| Need | Where | Grant `mc_app` already has |
|---|---|---|
| Owner, operator and payer changes, now or later | `machine_ownership_history` (kind, from/to customer and site, `effective_at`, `applied_at`, `cancelled_at`, reason) | INSERT; UPDATE `applied_at`, `cancelled_at` |
| One waiting change of each kind per machine | unique index `machine_ownership_history_one_waiting` | — |
| New site belongs to the new customer | FK `(tenant_id, to_site_id, to_customer_id)` | — |
| Distributor change | `machine_distributor_links` (`valid_to`, one active link per machine) | INSERT; UPDATE `valid_to`, `reason` |
| Replace and retire | `machines.lifecycle_status`, `replaced_by_machine_id`, `retirement_date` (CHECKs require them) | UPDATE on those columns |
| Revoke the QR token | `app.qr_remove(machine, reason)` (D-077 correction 4) | EXECUTE |
| Documents kept after a transfer | `attachments.kept_after_transfer`, `attachments.customer_id` | UPDATE `kept_after_transfer` |
| Timeline | `machine_activity_events` (`customer_id`, `in_service_summary`) | INSERT |

Two things the table cannot store, handled without a schema change:

- **"Needs review"** (rule 3, as changed by the owner on 23-Dec-2026). When the job finds that the
  machine has changed since the change was scheduled, it **cancels** the change
  (`cancelled_at`), so it can never apply. The audit entry (`machine.transfer_needs_review`,
  system actor) and a timeline entry of the same kind, with `ref_type = 'ownership_change'` and
  `ref_id` set to the change, record "Needs review" and what differed. `GET
  /ownership-changes?status=needs_review` lists cancelled changes that have this timeline entry.
  Staff schedule a new change if it is still right.
- **Cancellation reason.** `reason` holds the scheduling reason and cannot be updated, so the
  cancellation reason goes into the audit and timeline entries.

## 2. Permission

New: `machines.transfer`, held by the tenant admin and the service manager only (rule 1). It
covers transfer, operator, paying customer, distributor, replace, retire and cancelling a waiting
change. Distributor roles never hold it: a distributor user gets 403 on all of these.

## 3. Endpoints (REGISTRY module)

| Endpoint | Input | When it applies |
|---|---|---|
| `POST /machines/{id}/transfer` | `version`, `toCustomerId`, `toSiteId`, `effectiveDate` (omitted = now), `reason`, `keepDocumentIds` | now, or at the start of that date in the tenant's time zone |
| `POST /machines/{id}/operator` | `version`, `operatorCustomerId` (null removes), `siteId` (required when the current site would no longer fit), `effectiveDate`, `reason` | now or later |
| `POST /machines/{id}/paying-customer` | `version`, `payingCustomer` (`owner` or `operator`), `reason` | now |
| `POST /machines/{id}/distributor` | `version`, `distributorId` (null = own team), `reason` | now (rule 5) |
| `POST /machines/{id}/replace` | `version`, `reason`, `machine`: the new machine's registration fields, prefilled from the old one | now |
| `POST /machines/{id}/retire` | `version`, `retirementDate`, `reason` | now |
| `GET /machines/{id}/ownership` | — | history and waiting changes, newest first, with names |
| `POST /ownership-changes/{id}/cancel` | `version`, `reason` | now |
| `GET /ownership-changes?status=needs_review` | paging | staff review list |

All of these take the machine row lock and check the machine's version. So two staff acting on
the same machine at the same moment get one result and one 409 `VERSION_CONFLICT` (rule 8).
Scheduling a change also bumps the machine's version. Every endpoint writes an audit entry and a
timeline entry.

## 4. Rules as built

1. **Who** (rule 1): `machines.transfer` on every endpoint above. The machine must be in the
   caller's scope (404 outside) and approved: a pending or rejected machine cannot be transferred.
2. **Transfer now or later** (rule 2). Effective time:
   - **Later:** a future date is stored as `effective_at` = 00:00 on that date in the tenant's
     time zone (`tenant_settings.timezone`).
   - **Now:** an omitted date is applied in the same transaction, with `applied_at = now()`.

   Checks:
   - **Site:** the new site must belong to the new owner, or to the operator who remains (FK, plus
     a 400 with a plain message).
   - **One waiting change:** a second waiting change of the same kind is refused with 409 "This
     machine already has a waiting owner change; cancel it first" (unique index, caught).
   - **Cancelling** needs a reason.
3. **The job** (rule 3): `ownership-transfers`, in the worker.
   - **Scheduler:** a repeatable BullMQ job lists active tenants through `mc_platform` (which
     reads all tenants) and queues one job per tenant. Each queued job carries the tenant ID, and
     its job ID is the tenant plus the hour, so a repeat adds nothing.
   - **Per tenant**, on `mc_app` with the tenant set, the job reads due waiting changes
     (`effective_at <= now()`, neither applied nor cancelled). It then handles them one machine
     at a time, each in its own transaction:
     - lock the machine row;
     - re-read the change and skip it if it is no longer waiting;
     - check that the machine is still as the change expects. For an owner change, the current
       owner equals `from_customer_id`; for an operator change, the current operator equals
       `from_customer_id`. In both cases the new site must still be active and belong to the new
       customer, and the machine must be approved and not retired or replaced;
     - apply it; or, if anything differs, cancel it for review (section 1).
   - **Running twice changes nothing:** applied and cancelled changes are skipped. This is tested
     by running the job twice in a row and twice at once.
   - **Schedule** (answer 1): every hour, applying the changes due by then; a future date means
     00:00 on that date in the tenant's time zone.
4. **When a transfer applies** (rule 4, D-026, D-051):
   - **Owner change:** sets `customer_id` and the site. If the new owner was the operator, the
     operator is cleared.
   - **Payer:** the paying customer resets to the new owner when the old payer is no longer the
     owner or the operator. This writes its own audit entry and a `paying` history row.
   - **Previous owner or operator sees nothing.** Customer visibility is one rule in
     `common/access/customer-view.ts`, which M2-11 and M5 will use: a customer sees a machine
     only while it owns or operates it.
   - **New owner sees only the service summary:** timeline entries stored with its own
     `customer_id`, plus older entries flagged `in_service_summary`.
   - **Documents:** the new owner sees documents stored with its `customer_id`, plus those with
     `kept_after_transfer`. The transfer form lists the machine's documents; staff tick the ones
     that stay visible (`keepDocumentIds`), which sets `kept_after_transfer`. The flag is audited
     and stays on the document whether the transfer applies now, later, or is cancelled.
   - These are tested at service level with customer memberships made in the test, as in M2-5.
5. **Distributor change** (rule 5):
   - in one transaction, the old link gets `valid_to = now()` and the new link starts (or none,
     for the tenant's own team);
   - the old distributor's next request is 404 (the machine scope reads active links; tested);
   - `selling_distributor_id` is not touched.
6. **Replace** (rule 6). In one transaction:
   - register the new machine through the M2-6 registration code (approved, staff);
   - set the old one to `replaced`, with `replaced_by_machine_id = new`;
   - copy the servicing distributor to the new machine and end the old machine's link;
   - cancel the old machine's waiting changes;
   - call `qr_remove(old, reason)`.

   Refused, each with a test:
   - a machine replacing itself (CHECK, plus a 400);
   - a retired or already replaced machine (409);
   - a new machine that is the old one's predecessor (409).

   The old machine keeps its history, documents and timeline. The passport shows "Replaced by …"
   and "Replaces …" links.
7. **Retire** (rule 7):
   - **Required:** a date and a reason.
   - **Effects:** the lifecycle status becomes `retired` with its date; the distributor link ends;
     `qr_remove` runs; waiting changes are cancelled; the serial stays taken (D-078).
   - **Read-only:** a retired or replaced machine refuses every change (PATCH, configuration,
     components, documents, all endpoints above) with 409 "This machine is retired and can no
     longer be changed".
8. **Audit and timeline** (rule 8):
   - **Audit:** every action writes its own entry: `machine.transfer`,
     `machine.transfer_schedule`, `machine.transfer_cancel`, `machine.operator`,
     `machine.paying_customer`, `machine.distributor`, `machine.replace`, `machine.retire`.
   - **Timeline:** every action also writes a timeline entry.
   - **The job's entries** use `actor_kind = 'system'`.

## 5. Changes to M2-6 code

- **Operator and payer:** from M2-7, `PATCH /machines/{id}` no longer accepts the operator or the
  payer; they change through `/operator` and `/paying-customer`, so every change is in the
  ownership history. This changes a public API that is not yet merged.
- **Relocation:** moving the machine to another site of its owner or operator stays on PATCH, and
  writes a `machine.relocated` timeline entry.
- **Tests:** the M2-6 point 7 tests move to the `/operator` endpoint and keep their expectations.
- **Read-only rule:** `mayChange` adds "not retired or replaced".

## 6. Worker and configuration

- **New database connections:** the worker gets `DATABASE_URL` (`mc_app`) and
  `DATABASE_PLATFORM_URL` (`mc_platform`) besides `DATABASE_AUTH_URL`. Locally and in tests these
  are built like the API's. `.env.example` gains nothing if the names already exist; otherwise
  `pnpm setup:local add-missing` adds them.
- **CLI:** `pnpm --filter @machinecare/api run-job ownership-transfers <database>` runs one pass
  for local and test databases only (the same refusal as the seed). The Playwright journey uses it.

## 7. Screens (staff only)

- **Machine passport, Ownership panel:**
  - owner, operator, payer and site;
  - waiting changes with Cancel (reason);
  - history with dates and who made each change;
  - actions: Transfer, Change operator, Change payer.
- **Transfer form:**
  - new owner and a site (the new owner's first site filled in);
  - "Now" or a date;
  - reason;
  - the machine's documents, to tick those kept visible.
- **Distributor panel:** the servicing distributor, Change.
- **Replace:** a form prefilled from the old machine, with the new serial required.
- **Retire:** date and reason, with a confirmation that says what happens (read-only, link ends,
  QR stops working, serial stays taken).
- **Changes to review:** the changes the job cancelled because the machine had changed, each with
  what differed and a link to schedule a new one. Staff see a notice when there are any.

## 8. Tests (requirement IDs in names)

| Rule | Test |
|---|---|
| 1 | distributor admin 403 on every endpoint; contract manager 403; tenant admin and service manager 200 |
| 2 | transfer now changes owner and site at once; future transfer waits; a site of another customer is refused; a second waiting change of the same kind is refused; cancel needs a reason and is audited |
| 3 | the job applies a due change at 00:00 tenant time (time passed in, so testable); running it twice, in a row and at once, applies once; a change whose owner no longer matches is cancelled with "Needs review" in the audit and timeline, listed for review, and never applied |
| 4 | payer resets to the new owner and is audited; previous owner sees nothing; new owner sees only its own and service-summary entries, and kept documents only |
| 5 | distributor change ends the old link; the old distributor's next GET is 404; the new one sees it |
| 6 | replace links both, marks the old one replaced, revokes its QR token (made through `qr_register` in the test), keeps its history; self, retired, already replaced and predecessor are refused |
| 7 | retire needs a date and reason; then every change is 409; link ended; QR revoked; the serial is still refused for a new registration |
| 8 | two staff transferring the same machine at once: one 200, one 409; audit and timeline entries for each action |
| Journey | staff transfer a machine to a new owner at a future date; the job runs; the passport shows the new owner |

## 9. Answers (owner, 23-Dec-2026)

1. The job runs every hour and applies the changes due by then, in the tenant's time zone.
2. Operator and paying-customer changes go only through the ownership endpoints; they are removed
   from PATCH. PATCH may still move a machine between sites of its current owner or operator.
3. Replace: the new machine takes the old one's owner, site and servicing distributor by default
   (editable) and is approved when staff create it. The old machine's distributor link ends and
   its QR token is revoked.
4. Owner and operator changes: now or a future date. Paying-customer and distributor changes: now
   only.
5. Transfer, replace and retire are refused for pending and rejected machines.
6. The invitations journey waits for the sign-in page after "Sign out" (the race behind the
   M2-3 CI failure).
7. A change the job cannot apply is cancelled for review (section 1); a cancelled change can
   never apply.

## 10. For M3 (owner, 23-Dec-2026)

Every module that uses a machine for warranty, AMC or work orders must call
`MachinesService.usableMachine()`, with a test that a pending or rejected machine is refused.

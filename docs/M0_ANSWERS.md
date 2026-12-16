# MachineCare: M0 Design Answers

**How to use:** review and edit this file, put it in `docs/`, then send Claude Code the prompt at the end.
Sending that prompt approves Parts A to C. Part D is still open.

**(confirm)** = a working default. Build it as a setting, because the pilot customer may change it.

---

## A. Proposed decisions (OD-14 to OD-19)

### OD-14: Customer of two manufacturers

One sign-in per person, with a membership in each tenant.

| Point | Answer |
|---|---|
| `users` | Global table: email, name, status. No tenant data and no `tenant_id`. Password hash and MFA secret are in `user_identities` (see F, C1) |
| `memberships` | `user_id`, `tenant_id`, roles, distributor or customer link, status |
| Several tenants | The user picks a tenant after sign-in. The session holds one active tenant |
| Combined view | Never |
| Privacy | A tenant admin never sees that a user also belongs to another tenant. Inviting an existing email gives the same response as inviting a new one |

### OD-15: Serial number and manufacturer

Options (a) and (b). Use a `manufacturers` table inside each tenant, covering its own brands and third-party makes.

| Point | Answer |
|---|---|
| Link | Product model belongs to a manufacturer. The machine stores `manufacturer_id` too, with a constraint that it matches the model |
| Unique rule | `tenant_id` + `manufacturer_id` + normalised serial number |
| Normalised | Trimmed, upper case, spaces removed. Also keep the serial exactly as entered |
| Missing serial | Allowed with a "serial not available" reason and left out of the unique rule |
| Default | Create one manufacturer from the tenant name at onboarding, so a single-brand tenant never has to choose |

### OD-16: SLA clock

| # | Answer |
|---|---|
| a. Calendar | Support both 24×7 and a working calendar. Default: Monday to Saturday, 09:00 to 18:00, site time zone, with a holiday list **(confirm)** |
| b. Pause reasons | Pause: waiting for customer, site access not available, waiting for estimate approval. Waiting for parts does **not** pause by default, because it is usually the service team's delay. The tenant can change this for each reason **(confirm)** |
| Response clock | Never pauses for a hold reason |
| c. First qualifying response | First contact by a person that the customer can see: a message, a logged call, or arrival on site. Automatic acknowledgement and internal assignment do not count |
| d. Targets | Both. Order: AMC contract SLA, then tenant default by priority. The contract wins even when it is slower. Store the chosen policy and targets on the ticket, so later contract edits do not change history |
| e. Approaching | 75% of the allowed time used. Notify the assigned engineer and the service manager. At 100%, notify the service manager and management |
| Notify once | Once per ticket, per clock, per threshold, per set of targets. A priority change that resets the targets allows new alerts; if already past a threshold, send only the highest one, immediately (see F, gap 3) |

Starter targets, in working hours unless the policy is 24×7 **(confirm)**:

| Priority | Response | Resolution |
|---|---|---|
| Critical (machine down) | 2 hours | 16 hours |
| High | 4 hours | 24 hours |
| Medium | 8 hours | 40 hours |
| Low | 16 hours | 80 hours |

### OD-17: Chargeable service

| # | Answer |
|---|---|
| a. Approval | Only the customer approves. Staff **record** an approval; they do not give it. In the portal: customer admin by default; other customer users need the "can approve estimates" permission and access to the machine's site |
| Who can record | Service manager, tenant admin, distributor admin for linked machines, and the assigned engineer on site with a customer signature |
| Who can override | Service manager and tenant admin only. Reason is required and audited |
| b. Capture | Both: a portal button for the customer, and a staff entry with method, person's name, date and optional attachment |
| c. Tax | Yes. Each line stores amount before tax, tax rate and tax amount. Currency is on the estimate. The rate is a tenant setting, and the document is titled "Estimate", never "Tax invoice" |
| d. Increase | Tenant setting for tolerance. Default 0%, so any increase needs new approval, as in BRD 9.6 **(confirm)** |
| Revisions | An approved estimate is never edited. A change creates a new revision |

### OD-18: Backend

Confirmed: NestJS, Prisma, PostgreSQL row-level security.

| Point | Answer |
|---|---|
| Tenant context | Interactive transaction that first runs `set_config('app.tenant_id', <id>, true)`. Every query uses that transaction client |
| Scope | One transaction per unit of database work, **not** for the whole HTTP request. Never hold it open during email, PDF generation, file upload or other network calls |
| Helper | One `withTenant()` function. Lint rule or test to block direct use of the base Prisma client in modules |
| Fail closed | With no tenant set, policies return no rows |
| Roles | Migrations use the owner role. The app uses a non-owner role without `BYPASSRLS`, and tables use `FORCE ROW LEVEL SECURITY` |
| Outside tenant policies | `users`, `user_identities` and sessions, reached only through the auth module. `memberships` and `tenants` have row-level security with a sign-in read rule (see F, C2). TES admin actions use separate, audited services |
| Distributor and customer limits | Enforced in one shared API access layer with tests. Row-level security covers the tenant only in V1 |
| Early check | First task in M1: prove two-tenant isolation through the connection pool with parallel requests |

### OD-19: Scope and date

Section 24 is approved as the V1 scope, with the changes in Part E. Team size and target date: see Part D.

---

## B. Access model

### Sign-in

| Point | Answer |
|---|---|
| Method | Our own email and password for V1. No SSO |
| Implementation | Use a maintained auth library where it fits. Never write our own cryptography. Passwords hashed with Argon2id |
| Sessions | Server-side sessions with a secure, httpOnly cookie, so access can be revoked at once |
| MFA | Authenticator app. Required for TES admins and tenant admins, optional for others (BRD section 15) |
| Later SSO | Keep credentials in a separate `user_identities` table so an identity provider can be added |

### Distributor links

| Point | Answer |
|---|---|
| Link level | Machine. Customers and sites are visible through linked machines |
| New customers | A customer created by a distributor stores that distributor, so it stays visible before it has a machine |
| How many | One active servicing distributor per machine. Store links with start and end dates to keep history |
| Selling distributor | Separate optional field, for information only. It gives no access |
| After transfer | The old distributor loses access to the machine. The new one sees its full service history, but not the old distributor's estimates |
| Can see | Warranty and AMC coverage and status, plus estimates they created. Not AMC price |
| Can create | Customers, machines and tickets. New machines need tenant approval before warranty becomes active (see F, C4) |
| Engineers | Yes, distributors have their own engineers |

### Roles

Fixed roles in V1. Keep the role-to-permission map in code and check permissions, never role names. One person can hold several roles.

| Role | Covers |
|---|---|
| TES platform admin | Tenants and modules |
| Tenant admin | Settings, users, all tenant records |
| Management | Read-only, dashboards, export |
| Service manager | Tickets, work orders, SLA, estimates, maintenance, installation |
| Contract manager | Warranty plans, claims and AMC |
| Engineer | Assigned jobs and the machines on them |
| Distributor admin | Linked records and distributor users |
| Distributor engineer | Assigned jobs on linked machines |
| Customer admin | Own organisation, sites and users |
| Customer user | Own machines and requests, limited to chosen sites if set |

Branches are stored for reporting. They do not restrict access in V1.

### Customer users and QR

| Point | Answer |
|---|---|
| Joining | Invitation only, by the tenant, the linked distributor or the customer admin |
| QR content | A URL with a long random token. Never the Machine ID or serial number. A lost or copied label can be replaced with a new token |
| Scan without sign-in | Manufacturer branding, machine model, service phone number and a sign-in button. No serial number, customer, site or status |
| Public request form | Not in V1, because of spam and false requests |

### Modules

| Point | Answer |
|---|---|
| Who switches | TES platform admin only. The tenant admin sees the list read-only |
| States | Active and Inactive. Store as text with a check constraint so the other states can be added |
| When off | Existing records stay readable for staff with permission. New and edited records are blocked in the API. Work orders opened before the switch-off can be completed under the V1 grace policy (see F, C3) |

---

## C. Domain rules

### Warranty

| Point | Answer |
|---|---|
| Cover | Months, or months and operating hours, whichever comes first. Hours limit is optional |
| Hours source | Latest accepted reading. If it is older than a set number of days, return "pending review", not a guess |
| Levels | Machine plan, with optional component terms that can be shorter or longer |
| Exclusions | Structured by component and failure category, plus a free-text note. Only structured exclusions are evaluated automatically |
| Claim | Separate record linked to the ticket. One ticket can have several claims |
| Start event | Installation sign-off (default), delivery date, or a manually entered invoice date |
| History | Copy plan terms to the machine's warranty at activation. Later plan edits do not change it |

### AMC

| Point | Answer |
|---|---|
| Visit counters | Two per machine or contract: breakdown visits and preventive visits |
| What uses a visit | A completed on-site visit linked to the contract. Configured per contract |
| Does not use a visit | Remote support, cancelled visits, warranty work, and a repeat visit for the same fault within a set period (default 7 days) **(confirm)** |
| Balance | Calculated from a visit ledger, with audited corrections. Never an editable number |
| Price | Store amount before tax, tax rate and currency. Visible to tenant admin, management and contract manager |

### Work orders

| Point | Answer |
|---|---|
| Entity | One `work_orders` table with type: installation, breakdown, maintenance, inspection |
| Visits | Child `work_order_visits` table: engineer, planned time, actual time, outcome. One work order can need several visits |
| Type details | Separate tables only where needed, such as commissioning results |
| Links | Breakdown requires a ticket. Maintenance links to a plan. Installation needs neither |

### Product catalogue and components

| Point | Answer |
|---|---|
| Models | Simple tenant list: manufacturer, family, model, variant, documents |
| Components | Flat list in V1. Include a nullable `parent_id` so a hierarchy can be added later |
| Configuration | Name and value pairs on the machine. No configuration rules |

### Certificates and service reports

| Point | Answer |
|---|---|
| Format | PDF with tenant logo, address and number |
| Sign-off | Signature drawn on screen, typed name, designation, date and time |
| After sign-off | Keep the PDF unchanged with a checksum. Corrections create a new revision |
| Legal wording | Call it "customer acknowledgement", not "digital signature". Format requirements: see Part D |

---

## D. Still open

### From TES

| # | Question | Blocks |
|---|---|---|
| 1 | How many developers and testers, and how much of their time? | M0 done |
| 2 | Target date for the pilot? | M0 done |
| 3 | Approve hosting: AWS Mumbai region, managed PostgreSQL, S3 and Amazon SES? | M1 deployment |

### From the pilot customer

| # | Question | Blocks |
|---|---|---|
| 1 | Do engineers have mobile internet at customer sites: always, sometimes or rarely? | V1 scope |
| 2 | Service hours, weekly days off and holiday list? Any 24×7 customers? | M4 |
| 3 | Response and resolution targets promised today? | M4 |
| 4 | Does waiting for parts stop the clock in your contracts? | M4 |
| 5 | Number of machines, customers, sites, engineers and distributors? | M2 |
| 6 | Current machine, warranty and AMC spreadsheets, with 20 to 50 sample rows? Replace personal details first | M2 |
| 7 | Sample commissioning certificate, service report and AMC contract? | M3 |
| 8 | Required numbering format? | M2 |
| 9 | Does every engineer and customer user have an email address? | M1 |

### Defaults until answered

| Item | Default |
|---|---|
| Locale | INR, Asia/Kolkata, English, DD-MM-YYYY |
| Numbering | Prefix, financial year and sequence, such as `TKT/2026-27/00001`. Separate sequence per tenant and document type |
| Internet | Connection required. Unsent form text is kept on the device so a dropped signal does not lose it. This is not offline mode |

---

## E. BRD changes caused by these answers

| BRD item | Change |
|---|---|
| OD-13 to OD-18 | Mark as decided |
| OD-14 and 12.3 | Clarify: one sign-in, separate membership per tenant, no combined view |
| FR-MCH-004 | Change from `V1` to `V1 part`: flat component list now, hierarchy later |
| Section 5 | Distributor access is by linked machine, plus customers the distributor created |
| 9.7 | Waiting for parts does not pause the clock by default |
| AC-021 | Notify once per clock and threshold, not once per ticket |
| 6.4 | V1 uses Active and Inactive only |
| 12.1 | Add manufacturers, memberships, user identities, work order visits and AMC visit ledger |

---

## F. Conflict resolutions and gap answers (approved 15-Dec-2026)

### C1: Credentials

`users` holds email, name and status. Password hash and MFA secret are in `user_identities`. The MFA secret is encrypted at rest.

### C2: Memberships and row-level security

| Point | Answer |
|---|---|
| Read rule | `memberships` SELECT allowed when `tenant_id` is the current tenant, or `user_id` is the signing-in user |
| Writes | INSERT, UPDATE and DELETE require `tenant_id` to match the current tenant |
| When the user ID is set | Only during sign-in and tenant switching. Never in normal tenant requests, so a user's other memberships never appear inside a tenant |
| `tenants` | Matching read rule, so sign-in can show tenant names |
| Fail closed | No rows when neither value is set |
| Tests | A user cannot change their own role through this policy. A tenant admin cannot see a member's other tenants |

### C3: V1 module grace policy (BRD 7.4)

| Point | Answer |
|---|---|
| Covers | Only work orders opened before the module was turned off |
| Allowed | Visits, parts used, reports and sign-off needed to finish them |
| Blocked | New tickets, work orders, contracts and plans |
| Audit | Each record created under the grace policy |

### C4: Warranty for distributor-created machines

| Point | Answer |
|---|---|
| Start date | The configured commencement event, such as sign-off. Approval activates the warranty; it does not move the start |
| Expiry | Calculated from the original start date, not the approval date |
| Before approval | Coverage check returns "pending review". Pending review is never treated as chargeable automatically |
| Rejected | Warranty does not become active. The record, its history and the rejection reason are kept |
| Tests | AC-017 on an approved machine, plus a test for a pending one |

### Gaps

| # | Answer |
|---|---|
| 1. Estimate approval in the portal | Customer admin by default. Other customer users need a "can approve estimates" permission, given by the customer admin, and access to the machine's site |
| 2. Parts list | Maintained by tenant admin and service manager |
| 3. SLA alerts | Once per clock, per threshold, per set of targets. A priority change that resets the targets allows new alerts. If already past a threshold under the new targets, send only the highest one, immediately. AC-021 updated |
| 4. Scope wording | BRD section 24.2 and the note above section 8 say "approved on 15-Dec-2026". OD-19: scope approved, team size and date open |

Engineer internet access at pilot sites stays open and is a risk to the V1 scope.

---

## Prompt for Claude Code

```text
Read docs/M0_ANSWERS.md. Parts A, B and C are approved. Items marked (confirm) must be settings, not fixed values.

1. Record the decisions in docs/decisions.md.
2. Apply Part E to docs/BRD.md.
3. Add Part D to "Open questions" in docs/status.md.
4. Tell me if any answer conflicts with the BRD or with another answer. Wait for my reply if one does.
5. Otherwise continue with Part 2, step 2 of PROJECT_SETUP.md and propose the design. Wait for my approval.

Do not write application code yet.
```

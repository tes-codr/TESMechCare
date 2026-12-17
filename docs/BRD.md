**TES**

**MachineCare**

Business Requirements Document

**Configurable Modular Machine Lifecycle Management Platform**

Version 1.5 \| 15 December 2026  
Prepared for: Product Strategy and Engineering  
Prepared by: Tech Exponent System

# Document Control

| **Attribute** | **Value** |
|---|---|
| Document title | TES MachineCare – Business Requirements Document |
| Document ID | TES-MC-BRD-001 |
| Version / status | 1.5 / Draft for stakeholder review |
| Date | 15 December 2026 |
| Product type | Multi-tenant, configurable SaaS and on-premise platform |
| Primary audience | Product owner, business analysts, architects, engineering, QA, implementation and commercial teams |
| Classification | Confidential |

## Revision History

| **Version** | **Date** | **Description** |
|---|---|---|
| 0.1 | 14-Dec-2026 | Initial consolidated draft based on agreed product scope and sample customer configuration. |
| 1.0 | 14-Dec-2026 | Baseline BRD covering modular subscriptions, after-sales, commercial lifecycle, integrations, IoT and deployment. |
| 1.1 | 14-Dec-2026 | Added dual-experience product vision, machine-centric digital passport emphasis, operational UX, work automation, ERP-first adoption principles and measurable adoption outcomes. |
| 1.2 | 14-Dec-2026 | Added simplicity-first user experience requirements (22.8) and first-glance acceptance criteria (22.9). |
| 1.3 | 15-Dec-2026 | Added hybrid management of connected and non-connected machines (section 23). |
| 1.4 | 15-Dec-2026 | Added distributor model, SLA clock, chargeable service and Version 1 scope (section 24). Gave functional requirements IDs and release tags. Separated connectivity mode from communication health. Corrected Appendix A, module catalogue, section order and numbering. |
| 1.5 | 15-Dec-2026 | Applied M0 design answers: OD-13 to OD-18 decided; clarified one sign-in with per-tenant membership (OD-14, 12.3); FR-MCH-004 changed to V1 part; distributor access by linked machine (section 5); waiting for parts does not pause the SLA by default (9.7); SLA alerts once per clock, threshold and set of targets (9.7, AC-021); V1 module states (6.4); new entities in 12.1; V1 module grace policy (7.4); pending review never chargeable automatically (9.3); estimate approvers (9.6); warranty for distributor-created machines (FR-INS-006); V1 scope approved (section 8 note, 24.2, OD-19); on-premise object storage product to be selected (16.3); malware scanning and customer photos in M5, file rules before M5, M5 file order and M6 security test (24.4); milestone done-when conditions revised (24.4); "other contract" coverage is later (24.3). |

## Approval

| **Role** | **Name** | **Status / Date** |
|---|---|---|
| Business sponsor | To be assigned | Pending |
| Product owner | To be assigned | Pending |
| Solution architect | To be assigned | Pending |
| Engineering lead | To be assigned | Pending |

# Table of Contents

1\. Executive Summary

2\. Business Context and Objectives

3\. Product Vision and Principles

4\. Scope and Boundaries

5\. Stakeholders and User Roles

6\. Product Packaging and Modular Configuration

7\. Subscription, Pricing and Entitlement Requirements

8\. Functional Requirements

9\. Business Workflows

10\. ERP and External-System Integration

11\. IoT and Non-IoT Requirements

12\. Customer, Machine and Data Requirements

13\. Reporting and Analytics

14\. Non-Functional Requirements

15\. Security, Privacy and Audit

16\. Deployment and Operations

17\. Migration and Onboarding

18\. Acceptance Criteria

19\. Implementation Roadmap

20\. Risks, Assumptions and Dependencies

21\. Open Decisions

22\. Product Experience, User Workflows and Operational Adoption

23\. Hybrid Machine Management – Connected and Non-Connected Machines

24\. Version 1 Release Scope

Appendix A – Sample Customer Configuration

Appendix B – Glossary

Appendix C – Daily User Journeys and Automation Requirements

# 1. Executive Summary

TES MachineCare is a configurable, modular Machine Lifecycle Management Platform for machinery manufacturers, equipment suppliers, distributors and service organisations. It manages the relationship between a manufacturer and the customer throughout the operational life of a machine, while allowing each customer to subscribe only to the business capabilities required. The platform is designed around two connected experiences: a simple machine-care experience for end customers and a practical daily workspace for manufacturer and distributor sales, service and support teams. Its central objective is to reduce administrative effort, eliminate duplicate data entry and make existing work easier—not introduce another system that employees must maintain.

The platform supports three principal adoption patterns: (1) after-sales management only; (2) sales, commercial and after-sales lifecycle management; and (3) after-sales capabilities integrated with an existing ERP or in-house system. Customers may progressively add modules without migrating to a different product or losing historical records.

<table>
<colgroup>
<col style="width: 100%" />
</colgroup>
<thead>
<tr class="header">
<th><strong>Core product proposition<br />
</strong>One configurable platform. Customers select modules, define workflows, integrate existing systems, choose SaaS or on-premise deployment, and pay according to contracted modules and agreed usage metrics.</th>
</tr>
</thead>
<tbody>
</tbody>
</table>

## 1.1 Product outcomes

- Create a permanent digital identity and complete history for every physical machine.

- Manage sales and commercial transactions when selected, without forcing customers to replace an existing ERP.

- Control installation, commissioning, warranty, service, maintenance, AMC and spare-parts activities.

- Support IoT-enabled and non-IoT machines in the same tenant.

- Provide customer and field-engineer experiences through web, Android and iOS applications.

- Offer tenant-level configuration, subscription management, entitlement enforcement and usage-based billing.

- Provide a maintainable product using shared code, reusable modules and configuration rather than customer-specific code branches.

# 2. Business Context and Objectives

Machinery manufacturers commonly manage commercial records, machine installation details, warranties, service tickets, AMC contracts, spare-parts consumption and machine telemetry across separate systems, spreadsheets and communication channels. This fragments the machine's history and makes service delivery, renewal management and lifecycle profitability difficult to measure.

## 2.1 Business objectives

- Establish one machine-centric record connecting customer, site, product model, serial number, contracts, service and telemetry.

- Reduce manual coordination through reminders, workflows, SLA timers and event-driven notifications.

- Improve service response, resolution tracking and preventive maintenance completion.

- Increase recurring revenue visibility through AMC and service-contract renewals.

- Allow manufacturers to retain their existing ERP as the system of record for selected entities.

- Provide configurable commercial packaging that supports small, mid-sized and enterprise customers.

- Enable SaaS scale and customer-controlled on-premise deployment from a common product codebase.

## 2.2 Success measures

| **Measure** | **Definition / proposed measure** |
|---|---|
| Machine record completeness | Percentage of active machines with required identity, customer and site fields populated. |
| Service SLA compliance | Eligible tickets meeting their response and resolution commitments. |
| Preventive maintenance compliance | Due maintenance work orders completed within the configured window. |
| AMC renewal rate | Renewed eligible contracts divided by contracts due for renewal. |
| Integration reliability | Successful synchronisation transactions divided by total eligible transactions. |
| Tenant isolation | No unauthorised cross-tenant data access; verified through automated security tests. |
| Configuration lead time | Time from approved tenant configuration to operational readiness. |
| Subscription accuracy | Billed module and usage quantities reconciled to the signed subscription and metering policy. |

# 3. Product Vision and Principles

| **Principle** | **Requirement** |
|---|---|
| Machine-centric lifecycle | Every physical machine has a permanent internal Machine ID and traceable lifecycle history. |
| Modular by design | Business modules are independently selectable subject to declared dependencies. |
| Configuration over custom code | Tenant differences are expressed through supported metadata, workflows, forms, rules and mappings. |
| Integration-friendly | MachineCare can operate standalone or coexist with ERP and in-house applications. |
| IoT optionality | IoT is an optional capability; non-IoT machines remain first-class records. |
| Tenant isolation | Each tenant's data, users, documents, settings and entitlements are isolated. |
| Deployment flexibility | SaaS and on-premise use the same product codebase and versioned migrations. |
| Auditable transactions | Commercial, contractual, configuration and service changes are attributable and traceable. |
| Progressive adoption | Customers can add modules over time while retaining records and identifiers. |
| Work simplification | The platform must reduce total effort for sales, service and customer users; it must not create a parallel administrative burden. |
| Enter once, reuse everywhere | Information captured or synchronised once must be reused across machine, contract, service, reporting and customer records. |
| Automation by default | Prefill data, generate documents, trigger reminders, update related records and synchronise systems automatically wherever safe. |
| Two connected experiences | Provide role-focused experiences for end customers and manufacturer/distributor teams on one shared machine-centric data foundation. |

# 4. Scope and Boundaries

## 4.1 In scope

| **Domain** | **Capabilities** |
|---|---|
| Platform and tenant administration | Tenant provisioning, company/branch setup, users, roles, permissions, settings, licensing and audit. |
| Customer and machine registry | Customer accounts, contacts, sites, product models, machine serials, components, documents and lifecycle status. |
| Sales and commercial | Enquiries, quotations, revisions, offers, sales orders, agreements, invoicing and payment records when subscribed. |
| Delivery and installation | Dispatch references, delivery confirmation, site readiness, installation jobs, commissioning checklists and sign-off. |
| Warranty and guarantee | Coverage plans, component coverage, exclusions, commencement rules, claims and history. |
| Service and maintenance | Tickets, triage, assignments, SLA, work orders, preventive schedules, reports and feedback. |
| AMC and contracts | Contract creation, coverage, entitlements, visit usage, renewal pipeline and expiry notifications. |
| Spare parts | Parts catalogue, machine compatibility, consumption, replacement history and ERP stock integration. |
| Customer and engineer channels | Customer portal, engineer mobile app, notifications, QR identification and offline service capture. |
| IoT | Device and gateway registry, telemetry ingestion, alerts, machine status and service-event linkage. |
| Analytics | Sales, machine population, warranty, service, AMC, inventory and IoT reporting according to entitlements. |
| Integration | REST APIs, webhooks, file exchange, connector adapters, mappings, sync logs and retries. |

## 4.2 Out of scope for initial releases

- Full manufacturing ERP, MRP, production planning and shop-floor execution.

- General ledger, statutory accounting and complete financial accounting.

- HR, payroll and workforce administration.

- Machine control or safety-critical remote actuation.

- Guaranteed AI-based failure prediction; predictive analytics is a later capability subject to data quality and validation.

- Bespoke customer code forks or direct alteration of the shared product codebase.

## 4.3 External systems

Accounting, ERP, CRM, identity providers, payment gateways, SMS, email, WhatsApp providers, IoT gateways and customer-specific applications may be connected through approved connectors or APIs. Availability and scope depend on the relevant integration contract.

# 5. Stakeholders and User Roles

| **Stakeholder / role** | **Primary responsibilities** |
|---|---|
| TES platform administrator | Tenant provisioning, global module catalogue, pricing catalogue, platform licensing, platform operations and support. |
| Tenant administrator | Tenant settings, module configuration, users, roles, workflows, templates and integrations. |
| Management | Business dashboards, service performance, revenue, risk and operational oversight. |
| Sales team | Enquiries, quotations, offers, customer communications and sales hand-off. |
| Accounts / finance | Invoice and payment records, reconciliation and ERP finance synchronisation. |
| Dispatch / logistics | Delivery planning, dispatch references and delivery evidence. |
| Installation engineer | Site readiness, installation checklist, testing, commissioning and customer sign-off. |
| Service manager | Ticket triage, assignment, SLA, escalation, scheduling and service quality. |
| Service engineer | Assigned jobs, diagnosis, parts consumption, reports, time and customer acknowledgement. |
| Warranty manager | Coverage rules, claims, approvals, exceptions and warranty cost. |
| AMC manager | Contract coverage, visit entitlements, renewals and expiry pipeline. |
| Stores / inventory | Parts catalogue, stock integration, issue and consumption records. |
| IoT administrator | Device identity, gateway setup, telemetry definitions, thresholds and alerts. |
| Distributor administrator  | Distributor users and access to the customers, machines and service work linked to that distributor organisation. |
| Customer administrator | Customer users, sites, machines and customer-side service access. |
| Customer user | View permitted machines and documents, raise and track requests, request visits and provide feedback. |

Permissions shall be granular and may include View, Create, Edit, Approve, Cancel/Reverse, Export and Configure. Permissions must be scoped by tenant, company, branch, site, record ownership and module as appropriate.

Distributors and dealers work inside the manufacturer's tenant as distributor organisations. They are not separate tenants. A distributor user sees only the customers, sites, machines, tickets and contracts linked to that distributor organisation, and the manufacturer can see all of them. Access is granted by linked machine: a distributor sees the machines it is the active servicing distributor for, and the customers and sites of those machines, plus any customer the distributor created. Transferring a machine to another distributor changes its access link, not its Machine ID or history.

# 6. Product Packaging and Modular Configuration

## 6.1 Adoption patterns

| **Configuration** | **Description** |
|---|---|
| After-Sales Only | Machine registry, installation, warranty, service, maintenance, AMC, spares and customer channels as selected. Sales and invoicing need not be purchased. |
| Sales + Commercial + After-Sales | Enquiry, quotation, sales order, commercial documents, invoicing and payment records plus lifecycle and service capabilities. |
| Existing ERP + MachineCare | ERP/in-house system retains ownership of selected commercial/master data; MachineCare provides subscribed after-sales and machine lifecycle capabilities. |
| Custom module combination | Tenant selects any supported combination subject to module dependencies and minimum platform requirements. |

## 6.2 Module catalogue

| **Module code** | **Module** | **Core capabilities** | **Typical dependency** |
|---|---|---|---|
| REGISTRY | Machine Registry | Machine identity, serial number, site, model, configuration, components, documents and lifecycle history. | Core platform |
| CUSTOMER | Customer Management | Customer, contact, site and account relationships. Always included because every machine needs a customer and site. | Part of core platform; not separately selectable |
| SALES | Sales & Enquiry | Lead/enquiry, opportunity, customer requirement and sales hand-off. | Core platform |
| COMMERCIAL | Commercial Management | Quotation, revisions, offers, agreements and sales order. | Sales or configured standalone order entry |
| BILLING | Invoice & Payment | Invoices, payment records, allocations and receivable references. | Commercial or approved external billing adapter  |
| INSTALLATION | Installation & Commissioning | Dispatch references, delivery confirmation, site readiness, installation jobs, checklists, test records and sign-off. | Machine Registry |
| WARRANTY | Warranty & Guarantee | Coverage plans, claims, component coverage and exclusions. | Machine Registry |
| SERVICE | Service Management | Ticketing, triage, assignment, SLA, escalation, diagnosis and closure. | Machine Registry |
| MAINTENANCE | Preventive Maintenance | Plans, schedules, checklists and work orders. | Machine Registry |
| AMC | AMC Management | Contracts, coverage, visit entitlements, renewals and reminders. | Machine Registry |
| SPARES | Spare Parts | Parts catalogue, compatibility, consumption and replacement history. | Machine Registry; inventory connector optional |
| PORTAL | Customer Portal | Customer access to subscribed records, documents and requests. | Core plus relevant business modules |
| MOBILE | Engineer / Customer Mobile | Mobile workflows, offline service capture, QR scan and sign-off. | Relevant service/installation modules |
| IOT | IoT Monitoring | Device registration, telemetry, alerts and machine status. | Machine Registry and IoT ingestion |
| ANALYTICS | Analytics | Dashboards, reports and exports for entitled data sources. | Core plus relevant data modules |
| INTEGRATION | Integration Hub | Connectors, mappings, sync, webhooks and integration monitoring. | Core platform |

Notifications (FR-NOT) are part of the core platform. Dispatch and delivery (FR-DSP) is delivered with the Installation & Commissioning module. Neither is sold separately.

## 6.3 Dependency rules

- Machine Registry is required for machine-linked warranty, service, AMC, maintenance, installation, spares and IoT functions.

- Service, warranty, AMC and maintenance must not require Sales or Billing.

- Commercial Management normally requires Sales or a supported order-entry configuration.

- Billing may operate with MachineCare commercial records or through an approved external billing integration; the system must not create duplicate invoices.

- IoT requires device identity, machine association, ingestion configuration and applicable device entitlements.

- Portal access is limited to subscribed and authorised customer-facing capabilities.

- Analytics may display only data from modules and sources available to the tenant and user.

- Dependencies must be declared in the module catalogue and evaluated by the configuration engine, not hardcoded into individual screens.

## 6.4 Module lifecycle states

| **State** | **Meaning** |
|---|---|
| Not selected | Module is not part of the tenant's contracted configuration. |
| Pending approval | Requested but not commercially approved. |
| Pending activation | Contracted, but activation prerequisites or setup remain incomplete. |
| Active | Entitled, configured and available according to role permissions. |
| Suspended | Temporarily unavailable under subscription or administrative policy. |
| Pending deactivation | Scheduled to become unavailable on an agreed effective date. |
| Inactive | Not currently available; historical data is retained subject to retention policy. |

Version 1 uses Active and Inactive only. The other states are added later without changing stored data.

# 7. Subscription, Pricing and Entitlement Requirements

## 7.1 Subscription model (TES to tenant)

The platform shall support a base platform fee plus optional module charges and contracted usage charges. Pricing is maintained in a versioned catalogue and may vary by currency, market, deployment, customer segment, billing frequency, contract term and negotiated discount.

| **Pricing dimension** | **Possible charging basis** |
|---|---|
| Core platform | Tenant subscription / base fee |
| Business modules | Fixed module subscription |
| Machine Registry | Registered or active machine bands |
| Users and engineers | Named or concurrent seats, as contracted |
| IoT | Connected devices, telemetry volume or agreed package |
| Storage | Included allowance and contracted overage |
| API / integration | Connector fee, request band or project fee |
| Service volume | Ticket or work-order bands, only if contracted |
| Onboarding | One-time setup, migration and configuration fee |
| On-premise | Licence/subscription, support and maintenance terms |

## 7.2 Subscription billing requirements (TES to tenant)

- Support monthly, quarterly, half-yearly and annual billing periods.

- Support fixed, tiered, per-seat, per-machine, per-device and usage-based pricing.

- Support one-time implementation, data migration, connector development and onboarding charges.

- Support discounts, negotiated pricing, free trials, grace periods and contract-specific terms.

- Support consolidated subscription invoices across selected modules.

- Support proration for mid-cycle upgrades when the contract specifies it.

- Apply downgrades at the contracted effective date and prevent retroactive loss of paid access.

- Keep issued billing documents and historical subscription prices immutable; use credit/debit adjustments or replacement records as appropriate.

- Calculate GST or other applicable taxes using configured jurisdictional rules and approved tax integrations.

- Provide usage statements and reconciliation between metered consumption and billable quantities.

## 7.3 Entitlement evaluation

Every protected API and operation shall validate the following in order:

1.  Tenant identity and tenant status.

2.  Subscription status and effective dates.

3.  Module subscription and effective entitlement.

4.  Required module dependencies.

5.  Feature-level entitlement.

6.  User role and record-level permissions.

7.  Contracted usage limits and applicable overage policy.

8.  Operational readiness, such as completed integration or IoT configuration where required.

The frontend may hide unavailable modules, but backend enforcement is mandatory. Entitlement caches must be invalidated when subscription, role, module or configuration changes take effect.

## 7.4 Deactivation and data retention

- Deactivating a module must not cascade-delete its historical records.

- Read-only historical access may be retained if the contract and policy permit it.

- New transactions must be blocked after the deactivation effective date unless an approved grace policy applies.

- Version 1 grace policy: work orders opened before the module was turned off may be completed. The visits, parts used, reports and sign-off needed to finish them are allowed. New tickets, work orders, contracts and plans are blocked. Each record created under the grace policy is audited as such.

- Data export and retention must follow the tenant contract, legal requirements and documented retention schedule.

- Reactivation should restore access to retained records without recreating the tenant or machine identity.

# 8. Functional Requirements

Each requirement has a permanent ID and a release tag: V1 (in Version 1), V1 part (partly in Version 1, see 24.3) or Later (after Version 1). The tags are the Version 1 scope, approved on 15-Dec-2026.

## FR-PLT – Platform and tenant administration

- **FR-PLT-001 [V1]** Create, suspend, activate and configure tenants.

- **FR-PLT-002 [V1]** Support tenant companies, branches, departments, sites and user groups.

- **FR-PLT-003 [V1]** Maintain tenant-specific branding, locale, time zone, currency and numbering series.

- **FR-PLT-004 [V1 part]** Provide global module catalogue, feature catalogue, dependency and pricing administration.

- **FR-PLT-005 [V1 part]** Maintain tenant configuration versions and audit every publish/rollback.

## FR-CUS – Customer and site management

- **FR-CUS-001 [V1]** Maintain customer legal name, registration/tax identifiers, billing details, contacts and communication preferences.

- **FR-CUS-002 [V1]** Support multiple sites and site-specific contacts, operating hours and access instructions.

- **FR-CUS-003 [V1]** Support customer ownership, operator, dealer and service-provider relationships where applicable.

- **FR-CUS-004 [V1 part]** Import and export customer data using validated templates and APIs.

- **FR-CUS-005 [V1 part]** Support external IDs and source-of-truth ownership for ERP-managed customer data.

## FR-MCH – Machine registry and digital passport

- **FR-MCH-001 [V1]** Assign a permanent internal Machine ID independent of customer serial numbers and ERP identifiers.

- **FR-MCH-002 [V1]** Record manufacturer, model, variant, serial number, manufacturing date, delivery, installation, activation and retirement dates.

- **FR-MCH-003 [V1]** Record current owner, operator, customer site and historical site/ownership transfers.

- **FR-MCH-004 [V1 part]** Maintain configuration, component hierarchy, accessories, firmware/software versions and documents.

- **FR-MCH-005 [V1]** Support QR code or barcode identification.

- **FR-MCH-006 [V1 part]** Link sales, dispatch, installation, warranty, AMC, service, parts and IoT references to the machine.

- **FR-MCH-007 [V1]** Support replacement and decommissioning while preserving the predecessor machine's history.

## FR-SAL – Sales and enquiry

- **FR-SAL-001 [Later]** Capture enquiries, customer requirements, opportunity owner, expected dates and source.

- **FR-SAL-002 [Later]** Select product models, variants, configurable options and accessories.

- **FR-SAL-003 [Later]** Maintain enquiry status, activities, notes and attachments.

- **FR-SAL-004 [Later]** Convert approved/accepted opportunities to quotation or order workflows when enabled.

## FR-COM – Quotation and commercial management

- **FR-COM-001 [Later]** Create quotations with machine lines, optional accessories, services, installation, freight, discounts, taxes and terms.

- **FR-COM-002 [Later]** Maintain immutable quotation revisions and approval history.

- **FR-COM-003 [Later]** Generate configurable quotation and offer documents.

- **FR-COM-004 [Later]** Record customer acceptance/rejection and convert accepted quotations to sales orders.

- **FR-COM-005 [Later]** Capture customer purchase orders and commercial agreements.

- **FR-COM-006 [Later]** Support partial fulfilment and multiple invoices where configured.

## FR-BIL – Invoice and payment records (tenant to end customer)

- **FR-BIL-001 [Later]** Create or synchronise proforma and tax invoice references according to configured ownership.

- **FR-BIL-002 [Later]** Support invoice line items, taxes, due dates, payment terms and credit/debit adjustment references.

- **FR-BIL-003 [Later]** Record payments and allocate them to invoices where MachineCare owns finance records.

- **FR-BIL-004 [Later]** Prevent duplicate financial records during ERP synchronisation.

- **FR-BIL-005 [Later]** Provide outstanding and payment-status views without representing the module as a full accounting ledger.

## FR-DSP – Dispatch and delivery

- **FR-DSP-001 [V1 part]** Record dispatch references, delivery dates, transport details, packages and delivery evidence.

- **FR-DSP-002 [Later]** Support partial dispatch and multiple deliveries against an order.

- **FR-DSP-003 [V1]** Record customer delivery acknowledgement and discrepancies.

- **FR-DSP-004 [V1 part]** Link delivered serial numbers to the relevant order and customer site.

## FR-INS – Installation and commissioning

- **FR-INS-001 [V1]** Create installation jobs and assign qualified engineers.

- **FR-INS-002 [V1]** Record site readiness, planned date, actual visit and required resources.

- **FR-INS-003 [V1]** Use configurable checklists, measurements, test results and acceptance criteria.

- **FR-INS-004 [V1]** Capture photographs, attachments, observations and pending actions.

- **FR-INS-005 [V1]** Capture customer sign-off and generate a commissioning certificate.

- **FR-INS-006 [V1]** Activate machine lifecycle and warranty based on configured commencement rules. For a machine created by a distributor, warranty becomes active only after tenant approval; the start date stays the commencement event and expiry is calculated from it, not from the approval date. If the tenant rejects the machine, warranty does not become active and the record, its history and the rejection reason are kept.

## FR-WAR – Warranty and guarantee

- **FR-WAR-001 [V1]** Define warranty plans by machine, model, component, duration, coverage and exclusions.

- **FR-WAR-002 [V1]** Configure commencement event such as installation, delivery, invoice or other contractual event.

- **FR-WAR-003 [V1]** Register claims and evaluate coverage using effective dates and rules.

- **FR-WAR-004 [V1]** Record approval, rejection, exception reason, repair cost and replaced components.

- **FR-WAR-005 [Later]** Maintain guarantee commitments and measurable performance criteria separately from warranty coverage.

## FR-SRV – Service management

- **FR-SRV-001 [V1 part]** Register tickets through portal, mobile, email, telephone, API or IoT alert.

- **FR-SRV-002 [V1]** Link each ticket to customer, site, machine and optional component.

- **FR-SRV-003 [V1]** Classify category, severity, priority, impact, channel and contract coverage.

- **FR-SRV-004 [V1]** Assign engineers, teams, territories and response/resolution SLA.

- **FR-SRV-005 [V1]** Support remote and on-site service, internal notes, customer-visible updates and attachments.

- **FR-SRV-006 [V1]** Record diagnosis, root cause, corrective action, labour, travel, parts and customer acceptance.

- **FR-SRV-007 [V1]** Support escalation, reopen, duplicate/related tickets and controlled closure.

- **FR-SRV-008 [V1]** Maintain a complete audit trail and service history.

## FR-MNT – Preventive maintenance

- **FR-MNT-001 [V1 part]** Define maintenance plans by model, machine, operating hours, calendar interval or condition trigger.

- **FR-MNT-002 [V1]** Generate due schedules and work orders.

- **FR-MNT-003 [V1]** Maintain checklists, safety instructions, tools, parts and estimated duration.

- **FR-MNT-004 [V1]** Assign resources and record completion evidence.

- **FR-MNT-005 [V1]** Calculate next due date or usage threshold after completion.

- **FR-MNT-006 [V1]** Support overdue reminders and configurable escalation.

## FR-AMC – AMC and service contracts

- **FR-AMC-001 [V1 part]** Create AMC proposals and contracts with scope, exclusions, price, term and covered machines.

- **FR-AMC-002 [V1]** Support comprehensive, non-comprehensive, labour-only, preventive-only and custom coverage.

- **FR-AMC-003 [V1]** Track included visits, consumed visits, response/resolution commitments and contract balance.

- **FR-AMC-004 [V1]** Support one contract covering multiple machines and machine-specific coverage schedules.

- **FR-AMC-005 [V1]** Generate renewal pipeline and reminders at configurable intervals.

- **FR-AMC-006 [V1]** Prevent automatic renewal or coverage extension unless explicitly contracted and authorised.

## FR-SPR – Spare parts

- **FR-SPR-001 [V1 part]** Maintain parts catalogue, part numbers, revisions, units, compatibility and pricing references.

- **FR-SPR-002 [V1]** Record parts issued and consumed against installation or service work orders.

- **FR-SPR-003 [V1]** Track replaced component serial numbers where relevant.

- **FR-SPR-004 [Later]** Synchronise stock availability and consumption with ERP where configured.

- **FR-SPR-005 [V1 part]** Maintain machine-level replacement history and warranty on replacement parts.

## FR-PORT – Customer portal

- **FR-PORT-001 [V1]** Allow customer users to view only their authorised accounts, sites and machines.

- **FR-PORT-002 [V1]** Provide access to permitted documents, warranty and AMC status.

- **FR-PORT-003 [V1]** Allow service request creation, ticket tracking, visit requests and feedback.

- **FR-PORT-004 [V1 part]** Allow AMC renewal enquiry and spare-parts request where subscribed.

- **FR-PORT-005 [V1 part]** Apply tenant branding, language and role-specific visibility.

## FR-MOB – Mobile applications

- **FR-MOB-001 [Later]** Provide Android and iOS experiences for engineers and customer users according to entitlements.

- **FR-MOB-002 [V1 part]** Support assigned jobs, machine QR scan, checklists, photographs, reports and digital acknowledgement.

- **FR-MOB-003 [Later]** Support offline capture of authorised service activities and later synchronisation.

- **FR-MOB-004 [Later]** Detect conflicting updates and require explicit resolution rather than silently overwriting data.

- **FR-MOB-005 [Later]** Protect local cached data and provide remote session/token revocation.

## FR-IOT – IoT monitoring

- **FR-IOT-001 [Later]** Register devices, gateways, credentials, protocol and machine association.

- **FR-IOT-002 [Later]** Support MQTT and REST ingestion initially, with approved industrial protocol adapters through gateways.

- **FR-IOT-003 [Later]** Record telemetry definitions, units, quality, timestamps and source metadata.

- **FR-IOT-004 [Later]** Support heartbeat, online/offline status, buffering, duplicate detection and ingestion monitoring.

- **FR-IOT-005 [Later]** Apply configurable threshold and event rules.

- **FR-IOT-006 [Later]** Generate alerts and optionally create service tickets using idempotent event handling.

- **FR-IOT-007 [Later]** Keep high-volume telemetry in time-series storage, separate from transactional records.

- **FR-IOT-008 [Later]** Support retention, aggregation and access policies by tenant and subscription.

## FR-ANA – Analytics and reporting

- **FR-ANA-001 [V1 part]** Provide dashboards for management, sales, finance, installation, service, warranty, AMC, spares and IoT.

- **FR-ANA-002 [V1]** Filter and export data according to module entitlement and user permissions.

- **FR-ANA-003 [Later]** Provide machine lifecycle profitability and service-cost views when required source data is available.

- **FR-ANA-004 [Later]** Clearly distinguish missing, stale and unavailable IoT data from machine downtime.

- **FR-ANA-005 [Later]** Maintain report definitions and tenant-specific dashboard preferences.

## FR-NOT – Notifications

- **FR-NOT-001 [V1 part]** Support in-app and configurable email, SMS, push and approved messaging-provider channels.

- **FR-NOT-002 [V1 part]** Provide event-driven reminders for payment, dispatch, installation, warranty, maintenance, ticket SLA and AMC renewal.

- **FR-NOT-003 [V1]** Maintain templates, recipient rules, delivery status and retry history.

- **FR-NOT-004 [V1 part]** Respect customer communication preferences, consent and quiet-hour settings where applicable.

# 9. Business Workflows

## 9.1 Machine lifecycle

Enquiry (optional) → Quotation (optional) → Sales Order (optional) → Invoice/Payment (optional) → Dispatch (optional) → Installation/Commissioning → Machine Activation → Warranty/Guarantee → Service and Maintenance → AMC/Renewal → Upgrade/Replacement/Retirement.

A tenant using an external ERP may begin the MachineCare workflow from an ERP-synchronised machine, delivery or installation event. Commercial modules are not mandatory for after-sales operation.

## 9.2 Ticket lifecycle

| **Stage** | **Key activities** | **Exit condition** |
|---|---|---|
| Registration | Capture source, customer, site, machine, issue, attachments and contact. | Ticket ID assigned and required data validated. |
| Triage | Classify category, priority, impact and likely coverage. | Priority and SLA determined. |
| Assignment | Assign team/engineer, territory and target dates. | Responsible owner accepts or assignment is confirmed. |
| Diagnosis | Review history, telemetry, remote checks and inspection. | Diagnosis and action plan recorded. |
| Resolution | Perform repair, test, record labour and parts. | Resolution evidence and outcome recorded. |
| On hold (when needed) | Record the reason, such as waiting for parts, customer or site access. | Blocking reason cleared; ticket returns to its previous stage. |
| Customer confirmation | Share service report and obtain acknowledgement/feedback. | Acceptance captured or exception workflow initiated. |
| Closure | Record root cause, corrective action, costs and closure code. | Ticket closed with complete audit history. |
| Reopened or cancelled (when needed) | Record the reason and authorised user. | Reopened ticket returns to triage or diagnosis; cancelled ticket keeps its history. |

## 9.3 Warranty and AMC coverage evaluation

1.  Identify the machine and affected component, if applicable.

2.  Retrieve effective warranty, guarantee and AMC contracts.

3.  Evaluate dates, scope, exclusions, usage conditions and claim limits.

4.  Return a suggested coverage classification: warranty, AMC, other contract, chargeable or pending review. Pending review is never treated as chargeable automatically; a person decides. A machine awaiting tenant approval returns pending review for warranty.

5.  Allow authorised override with reason and audit event.

6.  Record the final commercial treatment on the ticket/work order.

## 9.4 Maintenance workflow

Maintenance plans may be calendar-based, running-hour-based or condition-based. The scheduler creates work orders within the configured planning window, assigns eligible resources, tracks completion and calculates the next due event. Missed schedules generate reminders and escalations.

## 9.5 AMC renewal workflow

The renewal engine identifies contracts approaching expiry, creates an internal renewal task, optionally prepares a renewal proposal, sends approved reminders and records customer decision. Suggested defaults are 90, 60, 30 and 7 days before expiry; each tenant may configure its own cadence.

## 9.6 Chargeable service workflow

This flow applies when coverage evaluation returns chargeable, and it must work without the Billing module.

1.  Engineer or coordinator records an estimate for labour, travel and parts on the work order.

2.  The estimate is shared with the customer.

3.  Customer approval or rejection is recorded with name, date and method. Only the customer approves; staff record the approval. By default the customer admin approves; other customer users need the "can approve estimates" permission, given by the customer admin, and access to the machine's site.

4.  Chargeable work starts only after approval, or after an authorised override with a reason.

5.  Actual charges are recorded at completion. Any increase over the approved estimate needs a new approval.

6.  The final amount is marked ready for invoicing. The invoice is raised in the tenant's existing accounting system, or in the Billing module when subscribed.

## 9.7 SLA clock rules

- Each SLA policy has a working calendar with working hours, weekly days off and holidays in the site's time zone, or is marked 24×7.

- The response clock starts when the ticket is registered and stops at the first qualifying response by the service team.

- The resolution clock starts when the ticket is registered and stops when resolution is recorded.

- The resolution clock pauses only for On hold reasons that the tenant allows, such as waiting for customer or site access. Waiting for parts does not pause the clock by default, because it is usually the service team's delay; the tenant can change this for each reason. Every pause records its reason, user and time.

- Reopening a ticket resumes the resolution clock. Time spent closed is not counted.

- Changing priority recalculates target times from the original registration time and is audited.

- Alerts are sent once per clock, per threshold, per set of targets. A priority change that resets the targets allows new alerts. If the ticket is already past a threshold under the new targets, only the highest threshold passed is sent, immediately.

# 10. ERP and External-System Integration

## 10.1 Integration modes

| **Mode** | **Description** |
|---|---|
| Standalone | MachineCare owns all selected data and processes within the subscribed modules. |
| ERP-integrated | Existing ERP remains system of record for selected master and commercial entities; MachineCare owns after-sales records. |
| Hybrid / partial | Ownership is assigned entity by entity, with controlled synchronisation in one or both directions. |

## 10.2 Supported integration mechanisms

- REST APIs using versioned contracts and documented authentication.

- Webhooks and event subscriptions for near-real-time business events.

- Scheduled CSV/Excel import and export for migration or legacy exchange.

- SFTP-based file exchange where required.

- Approved database adapters as an exception, with read-only or controlled staging patterns preferred.

- MQTT for IoT device and gateway ingestion.

- Custom connector adapters for proprietary in-house systems.

## 10.3 Data ownership and source of truth

The tenant administrator shall define the authoritative system for each entity, including customers, sites, product catalogue, sales orders, invoices, payments, machine serials, warranty, AMC, tickets, inventory and telemetry. Ownership may be assigned to ERP, MachineCare or an approved external system. Conflicting updates must follow explicit ownership and reconciliation rules.

## 10.4 Integration controls

- Field mapping, transformations, lookups, defaults and mandatory-field validation.

- External ID and internal ID cross-reference.

- Idempotency keys and duplicate prevention.

- Retry with backoff and dead-letter/error queue.

- Manual replay and reconciliation.

- Credential encryption, rotation and least-privilege access.

- Sync logs with request/response references and redaction of secrets.

- Connector health dashboard and alerts.

# 11. IoT and Non-IoT Requirements

IoT is optional at machine level. A tenant may manage connected and non-connected machines in the same machine registry. Machine records and after-sales processes must remain usable if telemetry is absent.

| **Machine type** | **Required behaviour** |
|---|---|
| Non-IoT | Manual readings, engineer inspection, customer updates, calendar maintenance and manual service reporting. |
| IoT-enabled | Device/gateway association, telemetry, heartbeat, threshold alerts, historical data and optional automated ticket creation. |
| Hybrid / upgradeable | Register initially as non-IoT and associate devices later without changing the Machine ID or losing history. |

## 11.1 Telemetry data attributes

| **Attribute** | **Description** |
|---|---|
| tenant_id | Owning tenant |
| device_id | Authenticated device identity |
| machine_id | Associated machine |
| parameter_code | Configured parameter identifier |
| event_timestamp | UTC event time |
| ingestion_timestamp | Server receipt time |
| value and unit | Measured value and engineering unit |
| quality | Quality/validity indicator |
| source | Gateway, protocol or integration source |
| sequence / idempotency key | Duplicate and ordering control |

## 11.2 IoT event handling

Telemetry shall be validated, normalised and stored in an appropriate time-series store. Rules may create alerts and, where configured, service tickets. Event-to-ticket processing must be idempotent and include deduplication, suppression and correlation rules to avoid ticket storms.

# 12. Customer, Machine and Data Requirements

## 12.1 Core data domains

| **Domain** | **Representative entities** |
|---|---|
| Tenant and organisation | tenants, companies, branches, departments, distributor_organisations, tenant_settings |
| Identity and access | users, user_identities, memberships, roles, permissions, user_roles, role_permissions, sessions |
| Customer | customers, customer_sites, contacts, customer_relationships |
| Catalogue | manufacturers, product_models, variants, configurations, components, model_components |
| Machine | machines, machine_components, machine_documents, machine_history, machine_transfers, distributor_machine_access, machine_readings, machine_activity_events |
| Commercial | enquiries, quotations, quotation_revisions, quotation_items, sales_orders, sales_order_items, customer_pos |
| Finance references | invoices, invoice_items, payments, payment_allocations, credit_debit_adjustments |
| Delivery and installation | dispatches, delivery_items, installation_jobs, checklists, commissioning_reports |
| Warranty and AMC | warranty_plans, warranty_contracts, warranty_claims, amc_contracts, amc_coverage, amc_visit_ledger, amc_renewals |
| Service | service_tickets, ticket_updates, assignments, work_orders, work_order_visits, service_reports, parts_consumption, sla_policies, working_calendars, service_estimates |
| Maintenance | maintenance_plans, schedules, work_orders (shared with Service), checklist_results |
| Inventory | parts, warehouses, stock_movements, parts_compatibility |
| IoT | iot_devices, gateways, telemetry_definitions, device_events, alerts, alert_rules |
| Configuration and billing | module_catalogue, module_features, dependencies, tenant_modules, tenant_features, subscriptions, subscription_items, pricing_catalogue, usage_records |
| Integration | integration_connectors, mappings, external_id_maps, sync_logs, webhook_subscriptions |
| Governance | audit_logs, approval_logs, configuration_versions, notification_logs |

## 12.2 Data design principles

- Use UUID primary keys and tenant-scoped unique constraints for tenant-owned records.

- Use foreign keys and composite tenant-aware constraints to prevent cross-tenant references.

- Maintain external identifiers separately from MachineCare internal IDs.

- Use immutable revision history for quotations, contracts and configuration publications.

- Use controlled reversal/cancellation for issued financial documents and closed service records.

- Store documents in object storage with metadata, access controls, checksums and version references.

- Keep raw high-volume telemetry outside the transactional database.

- Use UTC timestamps for storage and tenant-configured time zones for presentation and scheduling.

- Rule (OD-15): a machine serial number is unique for each manufacturer within a tenant. The same serial number may exist in another tenant.

## 12.3 Core entity relationships

A tenant owns companies, users, customers, subscriptions and configuration. A customer has sites and contacts. A machine belongs to a tenant and is associated with a customer/site, product model and serial identity. A machine may have components, documents, devices, installations, warranty coverage, AMC coverage, service tickets, work orders and historical transfers. Commercial records may originate in MachineCare or be linked from an external ERP using cross-reference records.

A distributor organisation belongs to one tenant and is linked to the customers and machines it supports. A person who uses machines from two manufacturers has one sign-in with a separate membership in each manufacturer's tenant. After sign-in the person picks one tenant; MachineCare never shows a combined view or combines data across tenants.

# 13. Reporting and Analytics

| **Dashboard** | **Indicative measures** |
|---|---|
| Management | Installed/active/retired machines, lifecycle population, revenue, service cost and customer health. |
| Sales | Enquiries, quotation value, conversion, order value and pipeline. |
| Finance | Invoices, receipts, overdue balances and reconciliation status. |
| Installation  | Pending installations, site readiness, completion time and acceptance exceptions. |
| Warranty | Active coverage, claims, failure categories, repair cost and component replacement. |
| Service | Open tickets, priority ageing, response/resolution SLA, MTTR, repeat complaints and engineer workload. |
| Maintenance | Due/overdue work orders, completion compliance and maintenance cost. |
| AMC | Active contracts, expiry pipeline, renewal rate, visit consumption and recurring revenue. |
| Spares | Parts consumption, replacements, stock synchronisation and frequently used parts. |
| IoT | Connected devices, stale/offline devices, alerts, telemetry quality and machine utilisation where measurable. |

Metrics must have documented definitions. For example, machine offline status must not be inferred solely from missing telemetry without considering heartbeat interval, connectivity state and data freshness.

# 14. Non-Functional Requirements

| **Area** | **Proposed requirement / target** |
|---|---|
| Performance | Standard API P95 target below 500 ms under agreed test load, excluding long-running integrations and reports. |
| Dashboard | Common dashboards target below 3 seconds under agreed data volume and infrastructure. |
| IoT alerting | Target processing within 10 seconds after valid ingestion for supported rules, subject to network and provider conditions. |
| Availability | SaaS target 99.9% monthly availability, excluding agreed maintenance and force majeure conditions. |
| Scalability | Initial sizing target to be agreed; architecture should scale tenant count, concurrent users, machines and IoT throughput independently. |
| Recovery Point Objective | Proposed target 15 minutes for critical SaaS data, subject to final backup architecture. |
| Recovery Time Objective  | Proposed target 4 hours for critical SaaS services, subject to disaster recovery validation. |
| Maintainability | Modular domains, automated tests, versioned migrations, API contracts and documented release process. |
| Portability | Same application codebase for SaaS and on-premise with environment-specific configuration. |
| Accessibility | Responsive web UI and accessible interaction patterns; target standard to be confirmed. |
| Observability | Centralised logs, metrics, traces, health checks and alerting. |
| Interoperability | Versioned REST APIs, webhooks, import/export and connector contracts. |

All numerical targets are initial planning targets and must be validated through sizing, load testing, customer deployment constraints and service-level agreements before contractual commitment.

# 15. Security, Privacy and Audit

- Enforce tenant isolation at API, service and database layers; frontend filtering alone is insufficient.

- Use role-based access control with optional attribute/record-level restrictions.

- Support MFA for privileged users and configurable identity integration.

- Encrypt traffic in transit and sensitive data at rest.

- Store passwords using a strong, modern password-hashing algorithm.

- Protect secrets and connector credentials using a secrets-management mechanism.

- Authenticate IoT devices and apply per-device credentials, rotation and revocation.

- Apply API rate limits, input validation, file scanning and secure upload controls.

- Record who changed commercial, contractual, configuration, access and service data, including timestamp and reason.

- Support data export, retention, deletion workflows and legal holds according to applicable law and contract.

- Use privacy-by-design and collect only data needed for defined business purposes.

Regulatory obligations, including applicable Indian privacy, GST, e-invoicing and electronic-record requirements, must be reviewed for each deployment and jurisdiction. This BRD defines product capabilities, not a legal opinion.

# 16. Deployment and Operations

## 16.1 SaaS

- Shared application platform with enforced tenant isolation.

- Tenant-scoped data, cache keys, queues, storage namespaces and audit records.

- Optional dedicated database or isolated deployment tier for enterprise contracts.

- Centralised upgrades with controlled migration and rollback strategy.

- Subscription, metering, billing and tenant support operations.

## 16.2 On-premise

- Independent customer deployment using supported container images and documented infrastructure requirements.

- Customer-controlled database, object storage, backup and network policies.

- Offline or restricted-connectivity licence validation where contracted.

- Versioned upgrade packages, migration checks and rollback procedures.

- Optional support connectivity with customer approval and audit.

## 16.3 Technology baseline (proposed)

| **Layer** | **Proposed technology** |
|---|---|
| Web | React + TypeScript |
| Backend | Node.js + NestJS |
| Mobile | React Native |
| Transactional database | PostgreSQL |
| Time-series | TimescaleDB or an equivalent supported time-series design |
| Cache / queues | Redis initially; additional event infrastructure as scale requires  |
| IoT messaging | EMQX MQTT or equivalent |
| Object storage | S3-compatible storage; Version 1 on premises uses SeaweedFS (pinned) through standard S3 calls (D-074) |
| API | REST + OpenAPI; webhooks and event contracts |
| Deployment | Docker-based deployment; orchestration selected by deployment scale |
| Monitoring | Prometheus, Grafana and centralised logging |

A modular monolith is recommended for the initial business application, with clear domain boundaries. IoT ingestion and selected platform services may be deployed independently where workload or resilience requirements justify it. Microservices should not be introduced solely for architectural fashion.

For a small team, Version 1 should use one NestJS application, one React web application and one PostgreSQL database, with Redis for background jobs. TypeScript is then used throughout. TimescaleDB, EMQX and React Native are added only when IoT and native mobile work starts. Licence terms of all bundled components must be checked before on-premise distribution.

# 17. Migration and Onboarding

## 17.1 Tenant onboarding sequence

1.  Create tenant and legal organisation profile.

2.  Select package and modules.

3.  Resolve dependencies and validate compatibility.

4.  Select deployment and capacity limits.

5.  Generate commercial proposal and subscription contract.

6.  Approve subscription and activate contracted entitlements.

7.  Configure users, roles, company structure and branding.

8.  Import customer, site, product and machine records.

9.  Configure workflows, forms, templates, SLA and notifications.

10. Configure ERP connector and source-of-truth mappings if selected.

11. Register IoT devices and gateways if selected.

12. Execute UAT and security checks.

13. Publish configuration and enable production access.

## 17.2 Migration requirements

- Provide validated templates for customers, sites, products, machines, warranty, AMC and service history.

- Support dry-run validation and error reports before production import.

- Preserve source-system IDs and migration references.

- Prevent duplicate records using agreed matching rules.

- Provide reconciliation counts and sign-off.

- Support staged migration and cutover with rollback plan.

# 18. Acceptance Criteria

| **ID** | **Scenario** | **Expected result** |
|---|---|---|
| AC-001 | Create two tenants with overlapping customer or serial values. | No cross-tenant access. Serial numbers are unique for each manufacturer within a tenant, and the same value is accepted in the other tenant. |
| AC-002 | Configure After-Sales Only. | Service and machine lifecycle work without requiring Sales or Billing modules. |
| AC-003 | Add Sales, Commercial and Billing. | Entitlements activate after approval and required dependencies are satisfied. |
| AC-004 | Disable a subscribed module at renewal. | New access is blocked at effective date and historical records remain governed by retention policy. |
| AC-005 | Register a non-IoT machine. | Machine can be serviced and maintained without device registration. |
| AC-006 | Associate an IoT device later. | Existing Machine ID and history remain unchanged; telemetry is linked to the machine. |
| AC-007 | Connect an external ERP. | Field mappings, ownership, sync logs, retries and duplicate protection operate. |
| AC-008 | Raise a warranty-period complaint. | Coverage evaluation follows the configured plan and records the outcome. |
| AC-009 | Create an AMC covering multiple machines. | Contract coverage and visit entitlements are tracked per configured rules. |
| AC-010 | Engineer completes a job offline. | Permitted data synchronises later with conflict handling and audit history. |
| AC-011 | Tenant user attempts an unlicensed feature. | Backend rejects the operation with a standard entitlement error. |
| AC-012 | Tenant exceeds a contracted limit. | Configured warning, block or overage policy is applied and metered. |
| AC-013 | ERP sends the same invoice event twice. | Idempotency prevents duplicate invoice creation. |
| AC-014 | Issue an IoT threshold alert repeatedly. | Deduplication/correlation prevents uncontrolled duplicate tickets. |
| AC-015 | Deploy on-premise release. | Supported installation, migration, backup and recovery procedures complete. |
| AC-016 | Distributor user signs in to a tenant with two distributors. | Only customers, machines and service work linked to their own distributor organisation are visible, including through the API. |
| AC-017 | Complete an installation with customer sign-off. | Commissioning certificate is generated, the machine is activated and warranty starts under the configured rule. |
| AC-018 | Preventive maintenance becomes due. | A work order is created once, overdue work triggers a reminder and completion sets the next due date. |
| AC-019 | Record a replaced part on a work order. | The part appears in the machine's replacement history without being entered again. |
| AC-020 | Revise an issued quotation. | A new revision is created and the issued revision remains unchanged. |
| AC-021 | A ticket approaches its SLA target. | The configured recipients are notified once per clock, per threshold, per set of targets, and delivery status is recorded. After a priority change resets the targets, a ticket already past a threshold triggers only the highest one, immediately. |
| AC-022 | Start chargeable work without customer approval. | The system blocks the work unless an authorised user overrides it with a recorded reason. |
| AC-023 | Put a ticket on hold for an allowed reason, across non-working hours. | Paused and non-working time is excluded from the resolution SLA and the pause is audited. |

# 19. Implementation Roadmap

| **Phase** | **Indicative duration** | **Deliverables** |
|---|---|---|
| 0 – Discovery and design freeze (V1) | 2–3 weeks | Approved BRD/SRS, domain model, UX, API contracts, security and deployment architecture. |
| 1 – Platform kernel (V1) | 4–6 weeks | Tenant provisioning, identity, RBAC, module catalogue, dependency resolver, entitlements and audit. |
| 2 – Configuration and subscription (Later; basic onboarding in V1) | 4–5 weeks | Onboarding wizard, pricing catalogue, subscription contracts, usage metering and billing events. |
| 3 – Machine and after-sales core (V1) | 6–8 weeks | Customer/site, registry, installation, warranty, service, maintenance and AMC foundations. Also dispatch references, manual readings, inspections, activity timeline, connectivity fields and basic notifications. |
| 4 – Spares, portal and mobile (Part V1) | 4–6 weeks | Spare parts, customer portal, engineer mobile, offline capture and additional notification channels. |
| 5 – Sales and commercial (Later) | 4–6 weeks | Enquiry, quotation, revisions, order, invoice/payment references and document templates. |
| 6 – Integration hub (Later; CSV import in V1) | 4–6 weeks | Connector framework, mapping, source-of-truth, sync, retries and reconciliation. |
| 7 – IoT (Later) | 5–7 weeks | Device registry, MQTT/REST ingestion, telemetry, alerts and ticket integration. Also communication health and connected-machine dashboards. |
| 8 – Analytics and hardening (Part V1) | 4–6 weeks | Dashboards, reporting, security testing, performance, SaaS/on-premise release readiness. |

The table covers the full product. Version 1 takes a smaller path through it, described in section 24. The durations are the earlier planning estimates and have not been recalculated for a small team.

Indicative durations are planning estimates. Workstreams may overlap after architecture and interface contracts are agreed. A release plan and staffing estimate must be produced after technical discovery.

# 20. Risks, Assumptions and Dependencies

| **Type** | **Item** | **Mitigation / action** |
|---|---|---|
| Risk | Module dependencies become inconsistent across screens and APIs. | Central module catalogue and entitlement service; automated dependency tests. |
| Risk | ERP ownership conflicts create duplicate or overwritten data. | Entity-level source-of-truth matrix, idempotency and reconciliation. |
| Risk | Tenant data leakage. | Database-level isolation, composite tenant keys, security testing and audit. |
| Risk | Customer-specific customisation creates upgrade burden. | Metadata-driven configuration and governed extension points; prohibit code forks. |
| Risk | IoT data volume increases cost and latency. | Separate time-series pipeline, quotas, retention, aggregation and capacity monitoring. |
| Risk | Offline mobile updates conflict with server records. | Version checks, conflict queue and explicit resolution workflow. |
| Risk | Subscription metering disputes. | Documented metric definitions, immutable usage records and customer usage statements.  |
| Assumption | Customers may select modules independently subject to published dependencies. | Confirm module catalogue and commercial packaging before launch. |
| Assumption | SaaS and on-premise share the same product codebase. | Validate supported infrastructure and upgrade policy. |
| Dependency | ERP APIs, credentials, field definitions and test environment. | Customer must provide technical contact, API documentation and sandbox. |
| Dependency | Tax, payment and messaging providers. | Select providers and validate country-specific requirements. |
| Dependency | IoT hardware, protocols and network access. | Complete device/gateway compatibility assessment and site testing. |

# 21. Open Decisions

| **ID** | **Decision required** | **Recommended direction** |
|---|---|---|
| OD-01  | Exact module catalogue and package names | Maintain a versioned catalogue; package names are marketing bundles, not hardcoded product modes. |
| OD-02  | Pricing and chargeable usage metrics | Define price book, included allowances, overage and rounding rules before commercial launch. |
| OD-03  | Billing ownership for ERP-integrated tenants | Allow MachineCare subscription billing separately from the customer's operational ERP invoicing. |
| OD-04  | Machine-count definition | Define whether billing counts all registered, active, installed or connected machines. |
| OD-05  | User and engineer licensing | Choose named seats, concurrent seats or role-specific seat bundles. |
| OD-06  | IoT usage model | Choose device, message, data-volume or bundled tiers and retention limits. |
| OD-07  | On-premise licence model | Define subscription/perpetual options, offline validation, support and upgrade rights. |
| OD-08  | Customer portal identity model | Decide tenant-managed users, SSO, invitation and customer organisation hierarchy. See OD-14 for customers of more than one manufacturer. |
| OD-09  | Mobile app distribution | Decide shared public apps with tenant branding versus private/white-label distribution. |
| OD-10  | Data retention and export | Define contract-specific retention, archive, export and deletion schedules. |
| OD-11  | Workflow configurability limits | Define supported no-code rules and approval conditions; avoid arbitrary script execution. |
| OD-12  | SLA and availability commitments | Validate measurable service levels by deployment tier and support plan. |
| OD-13  | Distributor tenancy model | Decided 15-Dec-2026: distributors work inside the manufacturer's tenant as distributor organisations. |
| OD-14  | End customers with machines from more than one manufacturer | Decided 15-Dec-2026: one sign-in per person with a separate membership in each tenant. The person picks one tenant after sign-in; no combined or cross-tenant view. |
| OD-15  | Serial number uniqueness | Decided 15-Dec-2026: unique on tenant, manufacturer and normalised serial number. Manufacturers are a list inside each tenant, covering its own brands and third-party makes. |
| OD-16  | SLA clock rules | Decided 15-Dec-2026 as in 9.7. Calendar, pause reasons and targets are tenant settings; pilot values still to be confirmed. |
| OD-17  | Chargeable service without Billing | Decided 15-Dec-2026 as in 9.6. Only the customer approves; staff record the approval. Service manager and tenant admin may override with a reason. |
| OD-18  | Backend technology | Decided 15-Dec-2026: NestJS, Prisma and PostgreSQL row-level security. |
| OD-19  | Version 1 scope and date | Scope approved 15-Dec-2026 (section 24). Team size and target date open. |

# 22. Product Experience, User Workflows and Operational Adoption

This section formalises the product direction that MachineCare must serve both the machine owner and the machinery manufacturer/distributor. The same platform and machine-centric data foundation must provide focused experiences for each audience. Product success is measured by the work it removes or simplifies, not by the number of screens or modules delivered.

## 22.1 Product philosophy

TES MachineCare is designed to simplify the complete machine ownership and service lifecycle. It provides manufacturers, distributors, sales and service teams, and end customers with a connected platform built around a permanent Machine Digital Passport. The platform integrates with existing ERP and business systems, eliminates duplicate data entry, automates routine activities and provides configurable modules that customers can adopt progressively. MachineCare must not become another system that employees need to maintain; it must make their existing work easier, faster and more reliable.

## 22.2 Two connected user experiences

### 22.2.1 End-customer Machine Care experience

The customer experience shall be machine-first and self-service oriented. A customer shall be able to locate a machine by scanning its QR code or searching an authorised machine portfolio. The experience shall expose only the records and actions permitted by the customer’s access rights and subscribed modules.

- View the permanent Machine ID, model, serial number, ownership, site, configuration and installed accessories.

- View warranty and guarantee dates, coverage, exclusions, claim status and relevant documents.

- View AMC contract status, covered services, SLA terms, expiry and renewal information.

- Raise a service request against the selected machine with issue category, description, photographs and preferred availability.

- Track ticket status, assigned engineer, planned visit, progress, service report and closure acknowledgement.

- View preventive-maintenance schedules, due activities, completed inspections and recommendations.

- Access manuals, drawings, certificates, commissioning documents and permitted commercial documents.

- Request spare parts or AMC renewal information where the relevant modules and workflows are enabled.

- View IoT health, alarms and operating information only when the machine has an associated, entitled IoT configuration.

### 22.2.2 Manufacturer and distributor workspace

The manufacturer/distributor experience shall be a daily operational workspace for sales, commercial, installation, service, support and management users. It shall present role-specific queues, tasks, alerts and machine context, rather than requiring users to navigate unrelated modules to complete routine work.

- Sales: enquiries, customer follow-ups, quotations, revisions, order status and installed-base visibility.

- Commercial: offers, agreements, order references, invoice/payment status and ERP hand-offs according to configured ownership.

- Dispatch and installation: delivery details, installation scheduling, commissioning checklist, photographs and customer sign-off.

- Service coordination: incoming requests, triage, warranty/AMC eligibility, SLA timers, assignment, escalation and workload queues.

- Field engineer: assigned jobs, machine history, diagnostic checklist, work performed, parts consumed, photographs, customer acknowledgement and offline capture where supported.

- Warranty and AMC teams: coverage rules, claims, contract utilisation, expiry pipeline, renewal follow-ups and exceptions.

- Spares and stores: service-related spare requests, reservations, consumption and synchronisation with the inventory system.

- Management: sales-to-installation visibility, installed base, service performance, SLA compliance, warranty cost, AMC renewals and customer service trends.

## 22.3 Permanent Machine Digital Passport

The Machine Digital Passport is the central product record and must be treated as a long-lived identity and event history, not merely a machine master form. Each physical machine shall receive one permanent internal Machine ID. This ID must remain stable through customer ownership changes, site transfers, distributor changes, ERP replacement, module changes and later IoT enablement.

- Identity: Machine ID, manufacturer, product family, model, serial number, manufacture date and lifecycle status.

- Ownership and location: customer, legal entity, plant/site, department, location history and authorised contacts.

- Commercial references: quotation, sales order, invoice, delivery and payment references, including external-system identifiers.

- Configuration: specifications, options, accessories, components, revisions, firmware/software versions and as-built configuration.

- Commissioning: dispatch, installation, acceptance checklist, commissioning readings, photographs and customer sign-off.

- Contracts: warranty, guarantee, AMC, service-level commitments, coverage, exclusions, entitlement and claims.

- Service and maintenance: requests, tickets, work orders, diagnosis, actions, engineer visits, inspection results, parts and reports.

- Connectivity: associated devices/gateways, IoT enrolment, telemetry references, alarms and connectivity history.

- Documents and lifecycle events: manuals, drawings, certificates, upgrades, refurbishment, transfer, replacement and retirement.

The passport shall preserve provenance, source-system references, timestamps, actor identity and change history. Deactivation of a module or subscription must not delete the machine passport or historical records. Access and retention shall follow tenant policy, contract and applicable law.

## 22.4 Work simplification and automation requirements

The platform shall minimise duplicate entry and administrative overhead. Related records shall be created or updated through controlled workflows and events, with clear ownership and auditability.

- Prefill customer, site, machine, model, serial number, contract and contact information from the selected machine passport or approved source system.

- Use a single service activity capture to update the work order, service history, machine passport, contract utilisation and relevant analytics without re-keying the same facts.

- Generate service reports, commissioning certificates, customer acknowledgements and renewal notices from configured templates and captured data.

- Automatically calculate warranty/AMC eligibility and show the applicable coverage rules during ticket triage and work-order execution.

- Trigger SLA timers, assignment queues, escalations, maintenance reminders and renewal reminders from configurable events and schedules.

- Update customer-visible ticket status and permitted machine history after approved workflow transitions.

- Synchronise records to the configured system of record and display sync state, exceptions and retry status to authorised users.

- Prevent duplicate tickets and repeated IoT-triggered work through idempotency, correlation and configurable alert-to-ticket policies.

- Allow offline service capture where enabled, with explicit conflict handling and secure synchronisation when connectivity returns.

- Use configurable mandatory fields and conditional forms so users capture only information relevant to the task and machine type.

Automation shall be observable and reversible where appropriate. Automated updates must record the triggering event, rule/version, execution result and affected records. The platform must not silently overwrite authoritative data or perform irreversible financial/contractual actions without the configured approval.

## 22.5 ERP coexistence and no-duplicate-entry requirements

MachineCare shall coexist with existing ERP, CRM, accounting and in-house applications. Each supported entity shall have a configurable system of record and synchronisation direction. MachineCare must not require customers to replace an existing ERP to obtain machine registry, warranty, AMC or after-sales capabilities.

- Configure ownership separately for customer/site, product catalogue, quotation, sales order, invoice, payment, machine identity, installation, warranty, AMC, service, spares and telemetry.

- Use external identifiers and cross-reference mappings to connect ERP records to MachineCare records.

- Provide reusable connector patterns, mapping templates, validation, idempotency, retries, dead-letter handling, replay and reconciliation.

- Expose integration health and actionable exceptions to authorised administrators; do not require routine manual checking of successful synchronisations.

- Allow a customer to start with an external-ERP after-sales model and later subscribe to MachineCare sales/commercial modules without changing the permanent Machine ID or rebuilding the tenant.

- Where an entity is mastered externally, MachineCare shall consume and reference it rather than create a competing authoritative record, except where an explicitly approved local extension is required.

## 22.6 Role-focused interaction and usability requirements

- Provide role-based landing pages with actionable work queues, due tasks, exceptions and relevant machine context.

- Keep common tasks short and avoid requiring users to navigate multiple modules for a single service or sales activity.

- Provide responsive web experiences and mobile-first field workflows for engineers and customer users.

- Support QR/barcode-based machine lookup and contextual actions from the machine passport.

- Use configurable checklists, templates, defaults and guided workflows while preserving consistent core data structures.

- Provide clear status, ownership, next action, due date and escalation information for operational records.

- Allow tenant branding and supported language/date/time/currency settings without customer-specific code forks.

- Ensure permissions are enforced server-side; user-interface hiding alone is not an access-control mechanism.

## 22.7 Success measures and acceptance criteria

The following measures shall be instrumented and baselined during pilots. Numerical targets should be agreed after observing representative customer workflows; the BRD does not assume unvalidated percentage improvements.

| **Measure** | **Definition / evidence** |
|---|---|
| Duplicate data-entry rate | Count of repeated manual entry for the same business fact across systems or modules; target reduction to be established in pilot. |
| Service administration time | Time spent by engineers/coordinators on record keeping and report preparation per completed job. |
| Service report automation | Share of completed jobs for which the report is generated from captured workflow data without re-keying. |
| ERP synchronisation reliability | Successful, reconciled integration transactions divided by eligible transactions, with exceptions visible. |
| Machine passport completeness | Share of active machines with required identity, ownership, configuration and lifecycle fields populated. |
| Time to raise a service request | Elapsed time for an authorised customer to identify a machine and submit a complete request. |
| Warranty/AMC decision time | Time required to determine coverage using configured rules and available contract data. |
| Renewal follow-up effectiveness | Eligible AMC renewals contacted before expiry and resulting renewal conversion. |
| User adoption | Active use by target sales, coordinator, engineer and customer roles; measured alongside task completion and user feedback. |
| Operational overhead | Manual reconciliation, spreadsheet maintenance and duplicate administration required to keep MachineCare and connected systems consistent. |

Minimum acceptance criteria: (1) a machine can be found by QR code and its permanent Machine ID remains unchanged across lifecycle events; (2) a service job can be completed with one guided capture and updates all authorised related records; (3) the customer can submit and track a request without re-entering known machine details; (4) warranty/AMC coverage is determined from configured rules with an auditable explanation; (5) ERP-owned data is not silently overwritten by MachineCare; (6) failed synchronisations are visible, retryable and reconcilable; (7) module deactivation preserves historical passport and service records; and (8) role-specific workflows reduce rather than add routine administrative steps.

## 22.8 Simplicity-First Product Experience

TES MachineCare shall be simple, clean and immediately understandable. A first-time user should understand the purpose of the screen and the next action without training or explanation wherever reasonably possible. The product shall prioritise clarity and task completion over feature density.

**UX-01 – First-glance clarity**

Each primary screen shall communicate its purpose, current status and most important next action clearly.

**UX-02 – Role-focused workspace**

Users shall see the tasks, records and actions relevant to their role. Irrelevant modules and controls shall not clutter their daily workspace.

**UX-03 – Simple navigation**

Navigation shall use a small, consistent set of clearly named sections. Common tasks should be reachable with minimal navigation and clicks.

**UX-04 – Plain business language**

Use familiar business terms and clear labels. Avoid unnecessary technical jargon, unexplained abbreviations and internal system terminology.

**UX-05 – Progressive disclosure**

Show essential information first. Advanced settings, detailed technical fields and infrequently used actions shall be available when needed, without overwhelming the default view.

**UX-06 – Consistent interaction patterns**

Forms, buttons, status indicators, search, filters, confirmations and error messages shall behave consistently across modules and web/mobile experiences.

**UX-07 – Sensible defaults and prefilled data**

Prefill known customer, site, machine, contract and user information from the Machine Passport or connected systems. Ask users only for information that is missing or requires confirmation.

**UX-08 – Automation over administration**

Automatically generate or update related records, reports, reminders, assignments and status changes where rules permit. Avoid asking users to enter the same information more than once.

**UX-09 – Clear feedback**

Every important action shall provide understandable confirmation, progress or error feedback, including what happened and what the user can do next.

**UX-10 – Responsive and accessible design**

The experience shall remain clear and usable on desktop, tablet and mobile, with readable typography, adequate touch targets and accessible contrast.

**UX-11 – Configuration without clutter**

Tenant-specific fields and workflows shall appear only where relevant. Configuration flexibility must not make the standard user interface complicated.

**UX-12 – Usability validation**

Before release, representative sales, service and customer users shall complete key tasks in usability testing. Confusion, avoidable steps and repeated data entry shall be recorded and resolved.

## 22.9 First-Glance Acceptance Criteria

- A first-time representative user can identify the main purpose of the home/workspace screen without assistance.

- A service engineer can open an assigned job, identify the machine and record service activity without re-entering available machine/customer details.

- An end customer can find a registered machine and locate its warranty/AMC status or raise a service request without navigating internal manufacturer functions.

- The default workspace displays only the modules and actions relevant to the user's role and tenant entitlements.

- Common workflows use consistent terminology, status labels, form layouts and action placement.

- Usability testing demonstrates that users can complete the agreed high-frequency tasks with minimal training; measurable targets shall be set during UX design.

# 23. Hybrid Machine Management – Connected and Non-Connected Machines

TES MachineCare shall support connected and non-connected machines within the same platform, customer account and Machine Digital Passport. IoT connectivity is an enhancement and shall not be a prerequisite for machine registration, warranty, AMC, service, maintenance or lifecycle management.

## 23.1 Business Requirement

Customers may operate a mixed installed base: some machines can transmit operating data and event logs automatically, while others have no internet connection or machine-data interface and must be inspected manually. MachineCare shall provide one consistent way to manage both categories and present their records together.

## 23.2 Machine Connectivity Classification

Each machine shall have two separate fields, so that setup is never confused with live health.

| **Field** | **Values** | **How it is set** |
|---|---|---|
| Connectivity mode | Connected, Non-connected, Not configured | Set by an authorised user and audited. Not configured means connectivity has not been assessed. |
| Communication health | Reporting, Overdue, Never reported | Calculated for Connected machines only, from the last successful communication and the configured health window. |

| **Label shown to users** | **Rule** |
|---|---|
| Connected | Mode is Connected and health is Reporting. |
| Temporarily Disconnected | Mode is Connected and health is Overdue. |
| Connected, awaiting first data | Mode is Connected and health is Never reported. |
| Non-connected | Mode is Non-connected. Readings and inspections are recorded manually. |
| Unknown / Not Configured | Mode is Not configured. |

Both connectivity fields shall be kept separate from machine operating status. Operating status may be Running, Stopped, Fault, or Unknown only when supported by actual machine data or an authorised manual observation. A non-connected machine, or a connected machine that has stopped transmitting, must not automatically be marked as Stopped or Fault.

## 23.3 Connected Machine Requirements

- Support ingestion of machine logs, telemetry, operating-hour readings, events and fault codes through an IoT gateway, supported machine interface or approved external platform.

- Support configurable machine/device association, parameter mapping, units, scaling, timestamps and data validation.

- Store historical readings and events against the permanent Machine ID.

- Support configurable thresholds and alerts for selected parameters, where data is available.

- Optionally create or recommend a service ticket from configured events; automatic ticket creation must be configurable by tenant, machine model and event type.

- Monitor gateway/device communication health and show last successful communication time.

- Retain source information and relevant timestamps for ingested records.

## 23.4 Non-Connected Machine Requirements

- Allow authorised users and service engineers to record readings manually, including operating hours and configurable technical parameters.

- Provide configurable inspection checklists, condition assessments and maintenance forms by machine model, customer or service workflow.

- Allow observations, diagnosis, work performed, photographs, attachments, parts used and customer acknowledgement to be recorded.

- Record who entered the information, when it was observed, when it was entered and the data source.

- Allow manual service and maintenance records even when an IoT gateway or machine connection is unavailable.

## 23.5 Unified Machine Activity Timeline

The Machine Digital Passport shall provide a chronological activity timeline combining relevant machine events from automatic and manual sources. The timeline shall include, as applicable:

- Automatic telemetry readings, threshold alerts, machine events and fault codes.

- Manual readings, inspections and condition observations.

- Customer complaints and service requests.

- Engineer visits, diagnosis, work performed, parts consumption and service reports.

- Preventive maintenance activities, AMC actions and warranty events.

Each timeline entry shall visibly identify its source (for example IoT, Manual, Customer, Engineer or ERP) and display the relevant event/observation time and record/upload time where applicable. The user should be able to understand the machine's history without switching between separate connected-machine and non-connected-machine records.

## 23.6 Connectivity Transition and Offline Operation

- A machine may change connectivity mode, or become Temporarily Disconnected, without changing its permanent Machine ID.

- When connectivity is enabled later, new telemetry shall append to the existing passport and timeline; existing manual history must remain intact.

- Where the mobile application supports offline operation, engineers shall be able to capture permitted readings, inspections, service notes and photographs offline and synchronise them when connectivity returns.

- Offline synchronisation shall preserve the original observation time and the later upload/synchronisation time, and shall prevent duplicate records during retry.

- If automatic telemetry is unavailable, authorised users must still be able to complete manual service and maintenance workflows.

## 23.7 Dashboard and User Experience

- Provide an installed-base view showing total machines and counts by connectivity classification.

- Show last communication time for connected machines and clearly flag machines whose communication is overdue.

- Do not imply that telemetry silence means the machine is stopped or faulty.

- Allow users to filter machine lists and reports by connectivity classification, operating status, customer, site and machine model, subject to permissions.

- Keep the standard machine view simple: show the current status, last update, key alerts and next action first; expose detailed telemetry and technical configuration only when needed.

## 23.8 Data Governance and Audit

- Every manual or automatic record shall be linked to the permanent Machine ID.

- Capture source type, source/device identifier where applicable, event time, recorded/received time and user/system identity.

- Apply tenant, role and machine-level access controls to telemetry and manually entered records.

- Maintain audit history for connectivity configuration changes, device associations, manual corrections and record synchronisation.

- Use configured units and parameter definitions consistently; retain original source values where transformation or scaling is applied.

## 23.9 Acceptance Criteria

1.  A tenant can register and manage both connected and non-connected machines in the same MachineCare environment.

2.  Every machine has one permanent Machine ID and one Machine Digital Passport irrespective of connectivity.

3.  A connected machine can receive and display supported telemetry/events with source and timestamp information.

4.  An authorised engineer can record manual readings, inspections, photographs and service activities for a non-connected machine.

5.  The machine timeline displays automatic telemetry and manual/service records together and distinguishes their sources.

6.  A telemetry-silent machine is shown as having a connectivity issue or unknown operating state, not automatically as stopped or faulty.

7.  A non-connected machine can be enabled for IoT later without changing its Machine ID or losing its previous records.

8.  Engineers can continue permitted manual workflows when gateway connectivity is unavailable; offline capture and safe synchronisation work where enabled.

9.  Dashboard totals and filters correctly distinguish Connected, Non-connected, Temporarily Disconnected, awaiting first data and Unknown/Not Configured machines.

10. Access to machine records and telemetry follows tenant and role permissions, and relevant changes are auditable.

# 24. Version 1 Release Scope

Version 1 is the smallest release that lets the pilot customer run after-sales service on MachineCare. The approach suits a small team: fewer modules, one codebase and no ERP or IoT dependency.

## 24.1 Confirmed inputs

| **Topic** | **Position on 15-Dec-2026** |
|---|---|
| Distributors | Work inside the manufacturer's tenant. |
| Pilot customer | Available for Version 1. |
| ERP integration | Not needed for the pilot. Later release. |
| IoT development and integration | Later release. |
| Team | Small team; exact size to be confirmed.  |
| Priority | Fast delivery with a stable product. |

## 24.2 Scope (approved on 15-Dec-2026)

| **Area** | **In Version 1** | **Later** |
|---|---|---|
| Platform | Tenants, users, roles, distributor organisations, module on/off, audit log | Pricing catalogue, metering, subscription billing, configuration rollback |
| Customer and machine | Customers, sites, machine passport, documents, QR code, CSV import | ERP synchronisation |
| Installation | Dispatch reference, installation job, checklist, sign-off, certificate | Partial dispatch against orders |
| Warranty and AMC | Plans, contracts, coverage check, claims, visit usage, renewal reminders | Guarantee performance tracking, AMC proposals |
| Service | Tickets, SLA clock, assignment, work orders, estimates, service report | Tickets from API, IoT or automatic email intake |
| Maintenance | Calendar and operating-hour plans using manual readings | Condition triggers |
| Spare parts | Simple parts list, parts used on jobs, replacement history | Stock, compatibility, pricing, ERP stock sync |
| Machine activity | Manual readings, inspections, activity timeline, connectivity mode field | Telemetry, alerts, communication health |
| Channels | Customer portal and engineer screens in the mobile browser | Android and iOS apps, offline capture |
| Notifications | In-app and email | SMS, WhatsApp, push, quiet hours |
| Reporting | Service, maintenance, warranty and AMC dashboards with export | Profitability, IoT and saved custom reports |
| Commercial | Not included | Sales, quotation, invoice and payment modules |
| Deployment | SaaS | On-premise |

Engineers need an internet connection in Version 1. Confirm that this is acceptable at the pilot customer's sites before the scope is approved.

## 24.3 Requirements partly delivered in Version 1

| **Requirement** | **In Version 1** | **Later** |
|---|---|---|
| FR-PLT-004 | Module on/off with dependency checks | Pricing administration |
| FR-PLT-005 | Audit of configuration changes | Versioned publish and rollback |
| FR-CUS-004 | CSV import and export | Public API |
| FR-CUS-005 | External ID fields | ERP ownership rules |
| FR-MCH-004 | Configuration as name and value pairs; flat component list | Component hierarchy, configuration rules |
| FR-MCH-006 | Links to all Version 1 records; commercial references as text | Links to sales and IoT records |
| FR-DSP-001 | Dispatch reference, date and delivery evidence | Package and transport details |
| FR-DSP-004 | Link to customer site | Link to sales order |
| FR-SRV-001 | Portal, and staff entry for phone and email requests | API, IoT and automatic email intake |
| FR-MNT-001 | Calendar and operating hours | Condition trigger |
| FR-AMC-001 | Contracts | Proposals |
| FR-SPR-001 | Part number, name, unit | Revisions, compatibility, pricing |
| FR-SPR-005 | Replacement history | Warranty on replacement parts |
| FR-PORT-004 | AMC renewal enquiry | Spare-parts request |
| FR-PORT-005 | Branding and role visibility | Additional languages |
| FR-MOB-002 | Same tasks in the mobile browser | Native app |
| FR-ANA-001 | Service, maintenance, warranty and AMC | Other dashboards |
| FR-NOT-001 | In-app and email | SMS, push and messaging providers |
| FR-NOT-002 | Installation, warranty, maintenance, SLA and AMC | Payment and dispatch |
| FR-NOT-004 | Communication preferences and consent | Quiet hours |

Coverage evaluation (9.3) in Version 1 returns warranty, AMC, chargeable or pending review. The "other contract" classification is a later release, together with guarantees (FR-WAR-005).

## 24.4 Build sequence

| **Milestone** | **Deliverables** | **Done when** |
|---|---|---|
| M0 Design | Schema, API contracts, key screens, pilot data sample | OD-13 to OD-19 closed and the Version 1 scope approved |
| M1 Platform | Sign-in, tenants, roles, distributor access, module on/off, audit | Tenant isolation and distributor scope proven on M1 tables, including parallel requests through the connection pool; entitlement error proven on a test endpoint; all agreed session, MFA, re-authentication and rate-limit tests pass; invitation and reset emails work |
| M2 Machine passport | Customers, sites, machines, documents, QR, import, timeline, manual readings | AC-001 passes in full; AC-016 passes for customers and machines; uploads and downloads tested on the on-premises staging server over HTTPS, from a phone on mobile internet; pilot customer's real machine list is imported and searchable by QR |
| M3 Installation and coverage | Installation, commissioning, warranty, AMC, coverage check; base work orders, visits, checklists, acknowledgements and PDF generation | AC-017 passes; AC-011 passes on real modules; coverage check and AMC visit ledger pass their own tests |
| M4 Service | Tickets, SLA, estimates, parts used, service report, notifications | AC-004, AC-008, AC-009, AC-019, AC-021, AC-022 and AC-023 pass; AC-016 passes for service work |
| M5 Maintenance and portal | Maintenance plans, customer portal, dashboards, malware scanning, customer photos | AC-002, AC-005 and AC-018 pass; customer can raise and track a request, including with a photo; a test malware file is blocked; each step of the M5 file order has a passing test |
| M6 Pilot release | Security test, backup restore test, usability test, pilot training | Security, backup restore and usability tests pass; the Version 1 parts of 22.7, 22.9 and 23.9 pass; at least two active TES admins exist; pilot customer signs off on live use |

Dates will be added after the team size is confirmed and M0 is complete.

**Files before M5.** Uploaded files are not scanned until M5. Only signed-in tenant staff, distributor users and engineers can open them, within their normal access, and they are shown as "Not scanned yet". Documents are downloaded, not opened inside the app; photos can be previewed. Customers cannot open uploaded files.

**M5 file order.** (a) Turn on the scanner for new uploads. (b) Scan all existing files. (c) Turn on the "only clean files" rule for everyone. (d) Only then open customer access to files and customer photo uploads. Each step has a test. A file that fails the scan is blocked and kept in quarantine, never deleted automatically; its record and history are kept and the tenant admin is notified. PDFs created by MachineCare are marked "system generated", need no scan and stay available to customers with access.

**M6 security test.** The M6 security test covers tenant isolation, distributor and customer access, sign-in, sessions and MFA, module entitlement, file upload, scanning and download, PDF generation, QR links, audit records, secrets and third-party packages. It is done when no critical or high issue is open, and every medium issue has an owner and a due date. Someone who did not write the code being tested carries it out.

## 24.5 Prepared now for later releases

- Tenant ID on every tenant-owned record, enforced in the database.

- Permanent Machine ID that never depends on a serial number or ERP identifier.

- External ID mapping table for later ERP integration.

- Connectivity mode on each machine, and source type, observed time and recorded time on every reading and timeline entry.

- Module entitlement checks on every protected API.

# Appendix A – Sample Customer Configuration

This sample is the baseline configuration used to validate the modular onboarding and entitlement design. It is a proposed configuration, not an activated or priced customer subscription.

This sample tests the full product. It is not the pilot configuration, which is in section 24.

| **Attribute** | **Sample value** |
|---|---|
| Package selection | Custom module combination |
| Deployment | SaaS |
| ERP integration | Other – custom ERP / in-house system |
| Machine connectivity | Both IoT and non-IoT |
| Selected modules | Registry, Service, Warranty, AMC, Maintenance, Spares, Installation, Sales, Commercial, Billing, Portal, Analytics, IoT, Mobile, Integration |
| Total selected modules | 15 (Customer Management is included in the core platform) |
| Commercial status | Pricing catalogue and subscription approval pending |
| Integration status | Connector details and mappings pending |
| IoT status | Device and gateway registration pending |

## A.1 Sample entitlement outcomes

| **Capability** | **Expected outcome** |
|---|---|
| Machine registration | Enabled for both IoT and non-IoT machines. |
| Service / warranty / AMC / maintenance | Enabled subject to Machine Registry and subscription validity. |
| Sales / commercial / billing | Enabled because explicitly selected; source-of-truth rules determine ERP interaction. With the ownership in A.2, Billing shows invoices and payments synchronised from the ERP and does not create them. |
| Customer portal | Enabled for customer-facing features corresponding to subscribed modules. |
| Analytics | Enabled for accessible and entitled data sources. |
| Engineer mobile | Enabled for assigned jobs and offline capture. |
| IoT monitoring | Enabled after device, gateway and ingestion setup; non-IoT machines remain supported. |
| ERP integration | Enabled through the Integration module. Custom connector onboarding required; no assumed compatibility or automatic data ownership. |

## A.2 Initial source-of-truth proposal

| **Entity** | **Proposed owner** |
|---|---|
| Customer and site master | Existing ERP, synchronised to MachineCare |
| Product catalogue | Existing ERP, synchronised to MachineCare |
| Sales quotation | MachineCare |
| Sales order | Existing ERP, linked to MachineCare reference |
| Invoice and payment | Existing ERP |
| Machine identity and lifecycle | MachineCare, with external ERP references |
| Installation and commissioning | MachineCare |
| Warranty and AMC | MachineCare |
| Service tickets and work orders | MachineCare |
| Spare stock balance | Existing ERP |
| Spare consumption against service | MachineCare, synchronised to ERP |
| IoT telemetry and alerts | MachineCare |

The proposed ownership map must be reviewed with the customer before connector activation. The source of truth may be configured per entity and, where necessary, per field.

# Appendix B – Glossary

| **Term** | **Definition** |
|---|---|
| Tenant | The manufacturer or equipment supplier organisation that subscribes to MachineCare, with its data logically isolated from other tenants. |
| Module | A selectable business capability with defined dependencies and entitlements. |
| Feature entitlement | Permission for a tenant to use a specific function within a subscribed module. |
| Usage meter | A recorded quantity used for limits, reporting or contracted billing. |
| Machine ID | Permanent internal identifier for a physical machine. |
| Digital Machine Passport | Consolidated machine identity, commercial, installation, contract, service, parts and telemetry history. |
| System of record | Authoritative system responsible for maintaining a data entity. |
| Connector | An adapter used to exchange data with an external application or system. |
| SLA | Service-level commitment such as response or resolution target. |
| AMC | Annual Maintenance Contract or other time-bound maintenance/service agreement. |
| RCA | Root Cause Analysis. |
| RLS | Row-Level Security. |
| Telemetry | Time-stamped machine/device measurements and events. |
| End customer | The organisation that owns or operates the machine and is served by the tenant. Called customer in the functional requirements. |
| Distributor organisation | A dealer or distributor working inside a manufacturer's tenant with access limited to its linked customers and machines. |
| Subscription billing | Charges from TES to a tenant for using MachineCare (section 7). |
| Tenant invoicing | Invoices from a tenant to its end customers (FR-BIL, Billing module). |
| Connectivity mode | Configured setting that says whether a machine is expected to send data automatically. |
| Communication health | Calculated result showing whether a connected machine is sending data on time. |

# Appendix C – Daily User Journeys and Automation Requirements

## C.1 Customer service-request journey

Customer scans the machine QR code → MachineCare resolves the authorised machine passport → customer selects issue category and enters issue details → known customer/site/machine/contract data is prefilled → request is submitted → service coordinator receives a prioritised task → customer sees permitted status updates → engineer completes the job → customer acknowledges the report → machine passport and service history are updated.

## C.2 Service engineer journey

Engineer opens assigned job → machine passport, prior service history and warranty/AMC coverage are displayed → engineer performs diagnosis and checklist → captures actions, readings, photographs and parts once → system prepares service report → customer acknowledgement is captured → approved job closure updates service history, contract utilisation, parts transactions and analytics → any ERP synchronisation is performed according to entity ownership.

## C.3 Sales-to-machine activation journey

Sales opportunity/quotation is created in MachineCare or received from the configured source system → order and dispatch references are linked → machine serial number is registered or matched → installation is scheduled → commissioning checklist and customer sign-off are captured → permanent Machine ID is activated → warranty/guarantee is initiated using configured rules → customer receives access to the machine passport.

## C.4 Automation guardrails

- Every automated action must be traceable to a configured rule, event or schedule.

- Financial, contractual and entitlement changes must follow approval and authorisation rules.

- Integration conflicts must be surfaced for resolution; no silent last-write-wins behaviour for authoritative business records.

- Notifications must respect tenant communication settings, recipient permissions and applicable consent requirements.

- Automation failures must be monitored and recoverable without creating duplicate tickets, work orders, invoices or machine records.

# Document End

This BRD establishes the business baseline for TES MachineCare. Detailed technical design, SQL schema, API contracts, UI specifications, deployment runbooks and test cases shall be produced in the SRS and engineering design package after stakeholder review and approval of the open decisions.

---
paths:
  - "apps/api/**/*"
---

# Backend rules
- Controllers validate input and call services. Business rules live in services.
- A module uses another module only through its exported service, never its tables.
- Use one error format: `code`, `message`, `details`, `requestId`.
- Use a separate error code for a missing module entitlement.
- Background jobs carry the tenant ID and are safe to run twice.
- SLA and due-date logic takes the current time as an input so it can be tested.
- Every endpoint that returns tenant data has a test proving another tenant cannot read it.

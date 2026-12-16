---
paths:
  - "apps/api/prisma/**/*"
---

# Database rules
- UUID primary keys. Times stored in UTC.
- Foreign keys between tenant-owned tables include `tenant_id`.
- Serial number is unique on tenant, manufacturer and serial number.
- The application connects with a role that does not own the tables and cannot bypass row-level security.
- Set the tenant for each transaction, so pooled connections never carry it over.
- Readings and timeline entries store source type, observed time and recorded time.
- External system IDs go in the mapping table, not on business tables.
- Never edit an applied migration. Add a new one.

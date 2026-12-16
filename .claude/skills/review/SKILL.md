---
name: review
description: Review current MachineCare code changes for bugs, data isolation, security and missing tests.
---

1. Read the current git diff.
2. Check tenant isolation, distributor access, module entitlement and audit entries first.
3. Then check logic errors, input validation, error handling, slow queries and missing tests.
4. Flag anything outside Version 1 scope.
5. Report in a table: severity, file and line, problem, fix.
6. Do not change code until asked.

---
name: new-feature
description: Plan and build one MachineCare task from docs/status.md. Use when starting a new feature or task.
---

1. Read `docs/status.md`, then the BRD sections for the task's requirement IDs.
2. Confirm every requirement is tagged `V1` or `V1 part`. Stop if one is `Later`.
3. Restate the task and its "done when" condition.
4. List the files to change, schema changes and risks. Wait for approval.
5. Build with tests, including tenant and distributor isolation where data is returned.
6. Run tests and lint. Show the results.
7. Update `docs/status.md`. Record new decisions in `docs/decisions.md`.

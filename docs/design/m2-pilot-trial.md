# M2-12 pilot data trial: the part that can be done now

Run on 25-Dec-2026, on a developer machine (Windows, Node 24.14.0, the Docker Compose
PostgreSQL 18, Redis and SeaweedFS), against the local test database. The real pilot file is
imported when it arrives (P6); this trial uses a made-up file of the same size the pilot named.

## The sample

`apps/api/src/modules/imports/pilot-sample.ts` makes it, the same way every time. No real names:
every company, person and serial number is invented and numbered.

| File | Rows | Size | What is in it |
|---|---|---|---|
| Customers | 500 | 55 KB | 300 customers ("Trial Packaging 001 Pvt Ltd" …), 200 with two sites and 100 with one: 500 sites, each with a contact |
| Machines | 2,000 | 165 KB | 2,000 machines over the 500 sites, five models, external IDs, serial numbers, installation dates, a distributor on every fourth, operating hours |

Run it with `pnpm --filter @machinecare/api pilot-trial` (local test database only, like the
database tests). It writes the files to `apps/api/test-results/pilot-sample/` and the timings
to `apps/api/test-results/pilot-trial.json`.

## Results

The import runs through the API as a person uses it: upload, dry run, commit. The screens are
timed through the API, 20 times each; the table gives the median and the 95th percentile.

| Step | Time |
|---|---|
| Customers file: upload | 0.3 s |
| Customers file: dry run (500 rows) | 1.5 s |
| Customers file: commit (300 customers, 500 sites, 500 contacts) | 7.0 s |
| Machines file: upload | 0.2 s |
| Machines file: dry run (2,000 rows) | 34.5 s |
| Machines file: commit (2,000 machines with readings and links) | 71.6 s |
| Machines list, first page of 20 | 39 ms (p95 44 ms) |
| Machines list, page 100 | 39 ms (p95 43 ms) |
| Search by serial number | 38 ms (p95 43 ms) |
| Search by customer name | 38 ms (p95 40 ms) |
| Open a machine passport (its six calls at once) | 60 ms (p95 77 ms) |

Both files imported with no errors, and every row was created (300 customers, 2,000 machines).

## Found on the way

1. **Fixed: the import commit timed out.** Prisma's interactive transactions stop after 5
   seconds by default; committing 300 customers took 7. The import's dry run and commit now get
   10 minutes (`withTenant` takes an optional timeout; every other transaction keeps 5 seconds).
2. **To improve: the machines import is slow, but works.** About 17 ms per row for the dry run
   and 36 ms per row for the commit, because each row looks up its model, customer, site and
   serial one at a time, and each new machine writes its audit and timeline entries one by one.
   The pilot's file (P5: its size is still to be confirmed) at 2,000 machines takes about
   two minutes in all, inside the 10-minute limit; at the 5,000-row file limit about five
   minutes. Looking the rows up in batches would make it several times faster; worth doing
   before the real file if P5 says it is larger.
3. **Screens are quick at this size.** Every machine screen answers in under 0.1 s with 2,000
   machines.

## Still to do with the real file (P6)

Import the pilot's own machine list, with customer names, contacts and serial numbers replaced,
through the same steps; give every machine a label (M2-9) and check that each token opens its
machine; repeat these timings with its size (P5); record them here.

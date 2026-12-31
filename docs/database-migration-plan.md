# Forward-only database migration plan

**Status:** Migrations `0000`–`0010` are implemented and verified on PostgreSQL 17. Preserve all applied migrations and Drizzle journal entries.

| Migration                        | Phase | Tables / changes                                                               | Status / compatibility                       |
| -------------------------------- | ----- | ------------------------------------------------------------------------------ | -------------------------------------------- |
| `0002_project_catalog.sql`       | 1     | Projects, node types/tree, test cases, automation bindings                     | Implemented; existing four tables unchanged  |
| `0003_execution_history.sql`     | 2     | Batches, scenario runs/attempts, steps, test-data versions                     | Implemented; comparisons remain standalone   |
| `0004_document_links.sql`        | 3     | Document requests, optional comparison FKs                                     | Implemented; new comparison FKs nullable     |
| `0005_evidence_links.sql`        | 4     | Evidence ownership, indexes                                                    | Implemented; reuses immutable artifacts      |
| `0006_phase1_to_4_hardening.sql` | 1–4   | Depth-change guard, metadata columns, immutability, evidence uniqueness        | Implemented; additive & legacy-compatible    |
| `0007_worker_leases.sql`         | 5     | Leases, fencing, due-work/stale-lease indexes                                  | Implemented; preserves status/verdict checks |
| `0008_comparison_findings.sql`   | 6     | Immutable findings table and report metadata index                             | Implemented; no historical verdict rewrites  |
| `0009_reporting_indexes.sql`     | 8     | Additional reporting/log indexes (`execution_events` already exists in 0003)   | Implemented; additive read-path indexes      |
| `0010_baseline_metadata.sql`     | API   | Nullable `project_id`, `document_type`, `archived_at` + indexes on `baselines` | Implemented; legacy baselines remain valid   |

Future numbers are reservations, not files to create now. Recheck the actual migration journal before implementation.

## Procedure per migration

1. Inspect SQL/journal/Drizzle mapping and applied migration IDs on a disposable PostgreSQL 17 instance.
2. Write additive SQL with Drizzle statement breakpoints; update journal, typed mappings, repositories and tests together.
3. Test fresh database migration from zero and repeat invocation (must be a no-op).
4. Test upgrade from a database seeded with `0000`/`0001` and queued/completed/failed/timed-out comparison rows; verify row counts, baseline pins, verdicts and source references unchanged.
5. Exercise unique keys, cross-project FKs, hierarchy cycles, idempotency, immutability and archival/deletion restrictions.
6. Run root checks and `npm run test:db --workspace=@intellidocqe/persistence`; record query plans for dashboard indexes where relevant.
7. Record backup/restore or forward corrective migration strategy. Never edit an applied migration or drop existing volumes to recover.

## Backfill rules

- Expand schema with nullable links first. Standalone comparison runs must remain queryable without scenario/document IDs.
- Backfill only when a deterministic relationship exists; never assign arbitrary projects/test cases to old rows.
- Add non-null constraints only after verifying all required rows have valid references. Avoid destructive cascading deletes.

## Local baseline verification (verified on PostgreSQL 17, Node v22.23.5)

- [x] `git status --short` and `git log -1 --oneline` from the actual checkout.
- [x] `npm ci` (`engines` relaxed to Node `>=22`, npm `>=10`; `engine-strict` removed).
- [x] `npm run lint`.
- [x] `npm run typecheck`.
- [x] `npm test`.
- [x] `npm run build`.
- [x] `npm run format:check`.
- [x] `npm run db:migrate --workspace=@intellidocqe/persistence` twice against disposable PostgreSQL 17.
- [x] `npm run test:db --workspace=@intellidocqe/persistence` against disposable PostgreSQL 17.
- [x] Upgrade verification from `0000`/`0001` with seeded legacy comparison runs through `0002`–`0006`; `0007`–`0010` applied twice cleanly (`20` tables in `intellidocqe`).

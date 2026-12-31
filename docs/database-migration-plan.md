# Phase 0: Forward-only database migration plan

**Status:** Design only; no new migrations applied. Preserve existing `0000_database_foundation.sql` and `0001_run_api.sql` and Drizzle journal entries. Whether a particular local database has applied them must be verified separately.

| Proposed migration             | Phase | Tables / changes                                                       | Compatibility                                    |
| ------------------------------ | ----- | ---------------------------------------------------------------------- | ------------------------------------------------ |
| `0002_project_catalog.sql`     | 1     | Projects, node types/tree, test cases, automation bindings             | Existing four tables unchanged                   |
| `0003_execution_history.sql`   | 2     | Batches, scenario runs/attempts, steps, test-data versions             | Existing comparisons remain standalone           |
| `0004_document_links.sql`      | 3     | Document requests, optional comparison FKs; baseline mapping if needed | New comparison FKs nullable; no guessed backfill |
| `0005_evidence_links.sql`      | 4     | Evidence ownership, indexes                                            | Reuse immutable artifacts                        |
| `0006_worker_leases.sql`       | 5     | Leases, fencing, due-work indexes                                      | Preserve status/verdict constraints              |
| `0007_comparison_findings.sql` | 6     | Findings and report metadata                                           | No historical verdict rewrites                   |
| `0008_execution_events.sql`    | 8     | Events and reporting indexes                                           | Append-only history                              |

Numbers are reservations, not files to create now. Recheck the actual migration journal before implementation.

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

## Local baseline verification (not yet performed)

- [ ] `git status --short` and `git log -1 --oneline` from the actual checkout.
- [ ] `npm ci` with repository-pinned Node/npm.
- [ ] `npm run lint`.
- [ ] `npm run typecheck`.
- [ ] `npm test`.
- [ ] `npm run build`.
- [ ] `npm run format:check`.
- [ ] `npm run db:migrate --workspace=@intellidocqe/persistence` twice against disposable PostgreSQL 17.
- [ ] `npm run test:db --workspace=@intellidocqe/persistence` against disposable PostgreSQL 17.
- [ ] Inspect `\dn`, `\dt intellidocqe.*`, `\dt drizzle.*` in `psql`.

**Phase 1 entry gate:** ERD and constraints documented, no destructive migration risk, local baseline results recorded. No new DDL in Phase 0.

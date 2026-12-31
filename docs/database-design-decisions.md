# Phase 0 database architecture decisions

**Status: Proposed and internally reviewed.** No approval needed to continue drafting or testing; production data retention and authentication policy require a later security-owner decision.

| ID  | Decision                                                                        | Rationale                                                                                  |
| --- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| D01 | One client per PostgreSQL deployment initially                                  | Matches current schema; multi-tenant hosting requires separate tenant scoping              |
| D02 | Configurable project **tree** with typed nodes                                  | Insurance LOB/Transaction/Feature defaults, other industries possible; no multiple parents |
| D03 | One primary hierarchy node per test case; tags for cross-cutting classification | Avoids duplicated test identities and ambiguous dashboard counts                           |
| D04 | Stable Cucumber binding tag + repository/scenario key                           | Scenario names/paths change; `@qe_case_PNC_NB_001` remains stable                          |
| D05 | Separate execution batch, logical scenario/example run and retry attempt        | Every attempt and step retains historical identity                                         |
| D06 | Versioned test data; payload bytes outside PostgreSQL                           | Reproducible tests without storing policyholder PII in generic JSONB                       |
| D07 | Multiple document requests/comparisons per attempt                              | A single insurance transaction can produce schedule, notice and letter PDFs                |
| D08 | Explicit approved `baseline_version_id` for MVP                                 | Avoids ambiguous automatic baseline selection; assignment table deferred until needed      |
| D09 | Reuse existing four tables, additive nullable links                             | No destructive migration or fabricated historical relationships                            |
| D10 | Separate scenario outcome, processing status and match/mismatch verdict         | A PDF mismatch is a completed comparison, not worker failure                               |
| D11 | PostgreSQL leases/`SKIP LOCKED` later, not a new queue now                      | Minimal infrastructure; lease fencing prevents stale worker writes                         |
| D12 | Immutable artifact keys and typed evidence ownership                            | Binary data outside DB, project-scoped downloads                                           |
| D13 | Archive catalog, retain historical executions until explicit policy             | No cascading deletion of historical runs                                                   |
| D14 | Idempotency scope by project and operation for new APIs                         | Current comparison key is deployment-wide; avoid collisions as projects grow               |
| D15 | Loopback-only development; centralized identity before remote access            | Current API is not production-authenticated                                                |

## Identity and lifecycle contracts

- Batch = one CI/manual invocation. Scenario run = one scenario/example execution in that batch. Attempt = one retry. Attempt numbers begin at 1 and increment; terminal attempts are never rewritten.
- Cucumber Scenario Outline example rows are distinct logical scenario runs, identified by an explicit example key; retries are attempts under that row.
- Scenario attempt may have zero documents (e.g., failure before generation) or several documents; each comparison pins an approved baseline version.
- Comparison statuses remain `queued`, `waiting`, `running`, `completed`, `failed`, `timed_out`. Verdict `match`/`mismatch` applies only to `completed`.
- Use unique event IDs scoped to attempt to deduplicate ingestion. Out-of-order events must be rejected or reconciled explicitly.
- Same-project relationships require composite FKs or transactional checks plus authorization. UUID FK alone does not enforce project isolation.

## Existing constraints and future risks

1. `comparison_runs.source_type` currently permits only `local`; vendor connectors need a new migration.
2. Current idempotency key uniqueness is deployment-wide; project-scoped ingestion needs distinct scope.
3. `baselines` now supports nullable `project_id`, `document_type`, and `archived_at` (`0010_baseline_metadata.sql`); legacy rows remain NULL until deterministic backfill.
4. Existing immutable triggers protect terminal runs and pinned inputs; worker lease transitions must honor them.
5. Historical execution and step data belong in separate tables, not directly in `comparison_runs`.

## Decisions deferred until their phase

- **Phase 1:** Final SQL implementation of cycle prevention, same-project FKs and NULL-safe sibling uniqueness.
- **Phase 3:** Whether explicit baseline assignment rules are necessary beyond version IDs.
- **Phase 7:** Java Cucumber or Cucumber.js adapter, based on the actual automation repository.
- **Before production:** Data retention duration, encryption/key management, project permissions and identity provider.

**Default:** Proceed with the recommended design unless implementation uncovers a concrete incompatible requirement. Record any change in this file before migrating.

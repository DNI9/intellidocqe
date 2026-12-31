# IntelliDocQE MVP Development Guide

**Source:** repository state after Phase 5–6 completion. **Status:** Phases 1–6 complete (loopback-only local-dev scope); Phases 7–10 pending.

## MVP objective

Cucumber scenario with test data → Project/LOB/Transaction/Feature/Test Case → document request → local PDF retrieval → compare with approved golden PDF → persist verdict, logs, evidence and history → React dashboard.

**Existing:** Node 22+ / TypeScript ESM workspaces (`.nvmrc` pinned to `26.13.1`, `engine-strict` removed), Express API, active PostgreSQL-leased worker, migrations `0000`–`0008`, catalog/history/document/evidence APIs, comparison-run API with optional Phase 3 links, local PDF connector, hardened `LocalArtifactStorage`, and deterministic `pdfjs-dist` PDF comparator with immutable `comparison_findings`. Cucumber adapter, reporting APIs, and auth/frontend remain pending. Preserve this work.

**MVP:** Single-client deployment, local PDF source, local immutable artifact storage, PostgreSQL worker, deterministic basic PDF comparison, Cucumber adapter, execution dashboard and authentication before network access. **Defer:** Direct SmartCOMM generation, cloud/SFTP connectors, OCR, advanced visual diff and multi-tenancy.

## Rules for coding agents

- Read `AGENTS.md`, architecture/database docs, source/tests and `git status`. Implement one approved phase; preserve existing work.
- Keep domain/application independent of Express/Drizzle; use package exports, not sibling `src` paths. Do not edit generated `dist`.
- Append journaled SQL-first migrations; never edit applied `0000`/`0001` or use `drizzle-kit push`.
- Preserve immutable baseline/test-data versions and historical attempts. Keep PDF bytes and sensitive payloads outside PostgreSQL.
- Run `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run format:check`; for database phases run migration twice and `npm run test:db --workspace=@intellidocqe/persistence` on disposable PostgreSQL 17.
- Mark `[x]` only after verifying acceptance and recording tests/commit. If blocked, leave unchecked.

## Target model

- `projects` → configurable `project_nodes` (insurance default LOB → Transaction → Feature) → `test_cases` → `automation_bindings` (stable Cucumber tag).
- `execution_batches` → `scenario_runs` → `scenario_attempts` → `step_results`; retries/example rows are separate attempts.
- `test_data_sets` → immutable `test_data_versions`; attempts pin exact version/reference.
- Scenario attempt → many `document_requests` → many `comparison_runs`; new links on existing comparison rows must initially be nullable.
- `artifacts` plus `evidence_links` associate immutable PDFs, logs, reports and screenshots.
- Automation status, comparison processing status and match/mismatch verdict are distinct. Golden version selection must be explicit/unambiguous.

## Phase 0: Baseline and ERD approval

**Depends:** None.

- [ ] Confirm current repository commit, APIs, migration journal, constraints and legacy data.
- [ ] Record baseline root checks and PostgreSQL tests in `docs/phase0-verification.md` (pending local execution).
- [x] Draft `docs/erd.md` with PK/FK, cardinalities, uniqueness, cycle prevention, archival and nullable legacy links (approval pending).
- [ ] Approve proposals in `docs/database-design-decisions.md` and `docs/database-migration-plan.md`; resolve open retention/security decisions.
      **Status:** In progress, documentation drafted; approval and local runtime verification pending. **Done:** ERD and migration plan approved. **Commit/evidence:** `_____` **Blockers:** `_____`

## Phase 1: Project hierarchy and test catalog

**Depends:** 0. **Workspaces:** persistence, application, API.

- [x] Add `projects`, `project_node_types`/rules, `project_nodes`, `test_cases`, `automation_bindings`.
- [x] Enforce stable keys, unique siblings, same-project parent, no cycles and archive-not-delete.
- [x] Implement project-tree and test-case create/get/list APIs, Cucumber tag binding.
- [x] Test duplicates, cycles, cross-project links, archived nodes and tag resolution.
      **Done:** Test case appears in correct hierarchy and resolves by tag. **Commit/evidence:** `0002_project_catalog.sql`, `0006_phase1_to_4_hardening.sql`, `mvp-routes.test.ts`, `phases-1-to-4.integration.mjs` **Blockers:** None (production auth deferred to Phase 9)

## Phase 2: Execution history and test data

**Depends:** 1. **Workspaces:** persistence, application, API.

- [x] Add `execution_batches`, `scenario_runs`, `scenario_attempts`, `step_results`, `test_data_sets`, `test_data_versions`.
- [x] Pin project, test case, environment, CI ID, Git SHA, tags, example row and immutable data version/reference.
- [x] Implement lifecycle/step ingestion, idempotency and cursor history APIs.
- [x] Test parallel scenarios, Scenario Outline examples, duplicate/out-of-order events, retries and interruptions.
      **Done:** Batch with retries retains every attempt and step. **Commit/evidence:** `0003_execution_history.sql`, `0006_phase1_to_4_hardening.sql`, `mvp-routes.test.ts`, `phases-1-to-4.integration.mjs` **Blockers:** None (production auth deferred to Phase 9)

## Phase 3: Document requests and comparison links

**Depends:** 2. **Workspaces:** persistence, application, API.

- [x] Add `document_requests` with attempt FK, document type, source, mode (`fetch-only` first), correlation ID, payload reference/hash, status/deadline.
- [x] Add nullable `document_request_id` and `scenario_attempt_id` to existing `comparison_runs` without breaking legacy rows.
- [ ] Add explicit `baseline_assignments` if needed; reject ambiguity and pin approved revision. (Explicit `baseline_version_id` used per D08.)
- [x] Extend submission API transactionally, preserving existing create/get/list and idempotency.
- [x] Test multiple PDFs per scenario, missing/ambiguous baselines, duplicates and legacy compatibility.
      **Done:** One attempt has two document requests and separate comparisons. **Commit/evidence:** `0004_document_links.sql`, `0006_phase1_to_4_hardening.sql`, `run-service.test.mjs`, `run-routes.test.ts`, `phases-1-to-4.integration.mjs` **Blockers:** None (`baseline_assignments` intentionally deferred per D08)

## Phase 4: Immutable artifact storage and evidence

**Depends:** 3. **Workspaces:** artifact-storage, application, persistence.

- [x] Implement `LocalArtifactStorage` behind application port with content-hash/versioned keys, SHA-256, byte size and atomic write/rename.
- [x] Reuse `artifacts`; add `evidence_links` with owner and purpose (PDF, report, screenshot, log).
- [x] Handle identical retries, conflicting content, orphan cleanup and crash after file write before DB commit.
- [x] Test concurrent writes, read-after-restart, hashes, path traversal, Windows/Linux behavior and missing files.
      **Done:** PDF survives restart, verifies by hash and links to the correct run. **Commit/evidence:** `0005_evidence_links.sql`, `0006_phase1_to_4_hardening.sql`, `local-storage.test.ts`, `mvp-routes.test.ts`, `phases-1-to-4.integration.mjs` **Blockers:** None (production auth deferred to Phase 9)

## Phase 5: PostgreSQL worker orchestration

**Depends:** 3–4. **Workspaces:** worker, jobs, persistence, application, source-connectors.

- [x] Add lease owner/token/expiry, retry metadata and due-work indexes; define allowed transitions.
- [x] Claim using short `FOR UPDATE SKIP LOCKED` transactions, fencing and lease recovery; no DB transaction during external I/O.
- [x] Poll local source with bounded retries/backoff, `next_poll_at` and absolute deadline.
- [x] Persist retrieved artifact and transition queued/waiting → `running`; do not mark completed before comparison.
- [x] Test two workers, stale lease, restart, late/missing/invalid PDF, storage failure and timeout.
      **Done:** Queued run retrieves a published PDF and reaches `running` once with artifact reference. **Commit/evidence:** `0007_worker_leases.sql`, `job-store.ts`, `packages/jobs`, `worker.test.ts`, `worker-and-findings.integration.mjs` **Blockers:** None

## Phase 6: PDF comparison and findings

**Depends:** 5. **Workspaces:** pdf-engine, worker, persistence, artifact-storage.

- [x] Implement deterministic MVP comparison: PDF validation, page count and extracted text, with pinned whitespace option.
- [x] Add `comparison_findings` and versioned comparison settings; create JSON report artifact.
- [x] Persist `running → completed` with `match`/`mismatch`, summary and timestamps; processing errors use `failed`.
- [x] Test identical, changed text, missing pages, corrupt/encrypted PDF and repeatability.
      **Done:** Matching and mismatching PDFs produce persisted verdicts and evidence. **Commit/evidence:** `0008_comparison_findings.sql`, `packages/pdf-engine`, `comparator.test.ts`, `worker-and-findings.integration.mjs` **Blockers:** None

## Phase 7: Cucumber integration

**Depends:** 2–6. **Workspaces:** automation adapter, API, contracts.

- [ ] Choose Java Cucumber or Cucumber.js based on actual automation repository; use stable `@qe_case_...` tag and structured events.
- [ ] Implement hooks for batch/scenario start, steps, document request, comparison polling and completion.
- [ ] Pass correlation ID, environment, CI/Git revision and data reference; never log generation secrets.
- [ ] Test Scenario Outline, parallel runs, duplicate events, retries and interrupted CI jobs.
      **Done:** Real Cucumber scenario yields linked batch → attempt → document request → comparison. **Commit/evidence:** `_____` **Blockers:** `_____`

## Phase 8: Reporting and evidence APIs

**Depends:** 2–7. **Workspaces:** persistence, application, API.

- [ ] Add `execution_events` and searchable log/evidence metadata; keep large files external.
- [ ] Implement hierarchy summaries, scenario history, run details, step results, findings and evidence downloads.
- [ ] Add project/node/test/status/environment/date filters and stable pagination.
- [ ] Define/test totals, pass/fail/blocked, latest/past run and comparison match rate without mixing verdict and execution status.
      **Done:** APIs support hierarchy, history, run detail, logs and evidence panels from mockup. **Commit/evidence:** `_____` **Blockers:** `_____`

## Phase 9: Minimal frontend and security

**Depends:** 8. **Workspaces:** React/TypeScript frontend, security, API.

- [ ] Build project → feature → scenario tree, filters, scenario runs, details, logs and evidence screens.
- [ ] Add accessible navigation, deep links, loading/empty/error states and refresh; backend owns aggregates.
- [ ] Implement centralized authentication and project-scoped authorization **before non-loopback deployment**; protect artifacts.
- [ ] Test access isolation, IDOR, unauthorized downloads, browser navigation and dashboard counts.
      **Done:** Authorized user views current and past runs/evidence; unauthorized access is denied. **Commit/evidence:** `_____` **Blockers:** `_____`

## Phase 10: MVP validation and release

**Depends:** 0–9.

- [ ] Validate fresh database setup, upgrade from `0000`/`0001`, repeated migrations and backup/restore.
- [ ] Run E2E matching, mismatching, delayed/missing PDF, retry, worker crash and parallel scenarios.
- [ ] Run full lint/typecheck/test/build/format, DB integration, Docker smoke, Windows connector and security checks.
- [ ] Review retention, redaction, cleanup, resource limits, documentation, demo and known limitations.
- [ ] Record reproducible MVP sign-off and deployment runbook.
      **Done:** Cucumber execution yields durable verdict, evidence and historical dashboard entry; all required checks pass. **Commit/evidence:** `_____` **Blockers:** `_____`

## Phase tracker

| Phase | Deliverable               | Status                                                              | Commit/PR |
| ----- | ------------------------- | ------------------------------------------------------------------- | --------- |
| 0     | Baseline and ERD          | In progress: documents drafted; local DB checks verified            |           |
| 1     | Hierarchy/catalog         | Complete (local-dev scope; auth deferred to Phase 9)                |           |
| 2     | Execution history/data    | Complete (local-dev scope; auth deferred to Phase 9)                |           |
| 3     | Document/comparison links | Complete (local-dev scope; `baseline_assignments` deferred per D08) |           |
| 4     | Artifact storage          | Complete (local-dev scope; auth deferred to Phase 9)                |           |
| 5     | Worker orchestration      | Complete (PostgreSQL leases, fencing, recovery, document sync)      |           |
| 6     | PDF comparison            | Complete (`pdfjs-dist` comparator, findings, JSON report artifacts) |           |
| 7     | Cucumber adapter          | Not started                                                         |           |
| 8     | Reporting APIs            | Not started                                                         |           |
| 9     | Frontend/security         | Not started                                                         |           |
| 10    | MVP validation            | Not started                                                         |           |

## Agent handoff template

```text
Phase and scope:
Migration(s)/files changed:
API/contract changes:
Tests run (commands and actual results):
Acceptance evidence:
Regressions checked:
Open blockers/risks:
Commit/PR:
Next phase prerequisites:
```

**Definition of done:** All phase checkboxes verified, acceptance demonstrated, tests passed, documentation updated and commit/PR recorded. Blocked tests mean the phase remains incomplete.

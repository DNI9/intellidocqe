# IntelliDocQE MVP Development Guide

**Source:** repository state after Phase 7–8 implementation. **Status:** Phases 1–8 complete (loopback-only local-dev scope); Phases 9–10 pending.

## MVP objective

External automation scenario (e.g., Cucumber) with test data → Project/LOB/Transaction/Feature/Test Case → document request → local PDF retrieval → compare with approved golden PDF → persist verdict, logs, evidence and history → React dashboard.

**Existing:** Node 22+ / TypeScript ESM workspaces (`.nvmrc` pinned to `26.13.1`, `engine-strict` removed), Express API, active PostgreSQL-leased worker, migrations `0000`–`0009`, shared `@intellidocqe/contracts` v1 Zod schemas, catalog/history/document/evidence APIs, comparison-run API with optional Phase 3 links, reporting/evidence APIs (`/api/v1/reports`), local PDF connector, hardened `LocalArtifactStorage`, and deterministic `pdfjs-dist` PDF comparator with immutable `comparison_findings`. Auth/frontend (Phase 9) and release validation (Phase 10) remain pending. Preserve this work.

**MVP:** Single-client deployment, local PDF source, local immutable artifact storage, PostgreSQL worker, deterministic basic PDF comparison, framework-agnostic ingestion contracts/APIs (**no Cucumber framework code in this backend**), execution dashboard and authentication before network access. **Defer:** Direct SmartCOMM generation, cloud/SFTP connectors, OCR, advanced visual diff and multi-tenancy.

## Rules for coding agents

- Read `AGENTS.md`, architecture/database docs, source/tests and `git status`. Implement one approved phase; preserve existing work.
- Keep domain/application independent of Express/Drizzle; use package exports, not sibling `src` paths. Do not edit generated `dist`.
- Keep this repository strictly backend-only for automation: never add Cucumber runners, feature files, step definitions, hooks, or Cucumber runtime dependencies.
- Append journaled SQL-first migrations; never edit applied migrations or use `drizzle-kit push`.
- Preserve immutable baseline/test-data versions and historical attempts. Keep PDF bytes and sensitive payloads outside PostgreSQL.
- Run `npm run lint`, `npm run typecheck`, `npm test`, `npm run build`, `npm run format:check`; for database phases run migration twice and `npm run test:db --workspace=@intellidocqe/persistence` on disposable PostgreSQL 17.
- Mark `[x]` only after verifying acceptance and recording tests/commit. If blocked, leave unchecked.

## Target model

- `projects` → configurable `project_nodes` (insurance default LOB → Transaction → Feature) → `test_cases` → `automation_bindings` (stable external tag, e.g., `@qe_case_...`).
- `execution_batches` → `scenario_runs` → `scenario_attempts` → `step_results`; retries/example rows are separate attempts.
- `test_data_sets` → immutable `test_data_versions`; attempts pin exact version/reference.
- Scenario attempt → many `document_requests` → many `comparison_runs`; new links on existing comparison rows remain nullable for legacy compatibility.
- `artifacts` plus `evidence_links` associate immutable PDFs, logs, reports and screenshots.
- **Non-blocking independent status:** Each `scenario_attempt` finishes immediately once its automation steps succeed (e.g., marked `passed`) without waiting for the rest of the batch or background PDF comparison. Automation status, comparison processing status, and match/mismatch verdict remain distinct so the dashboard always displays the actual live state. Golden version selection must be explicit/unambiguous.

## Phase 0: Baseline and ERD approval

**Depends:** None.

- [x] Confirm current repository commit, APIs, migration journal, constraints and legacy data.
- [x] Record baseline root checks and PostgreSQL verification results (recorded in [`docs/database-migration-plan.md`](database-migration-plan.md)).
- [x] Draft [`docs/erd.md`](erd.md) with PK/FK, cardinalities, uniqueness, cycle prevention, archival and nullable legacy links.
- [ ] Finalize production retention, encryption, and security decisions in [`docs/database-design-decisions.md`](database-design-decisions.md) (required before production deployment in Phases 9–10).
      **Status:** Local-dev baseline verified and schema implemented through `0008`; production retention/security decisions remain open. **Done:** ERD and migration plan verified; production security policy resolved prior to Phase 9/10 release. **Commit/evidence:** `docs/erd.md`, `docs/database-migration-plan.md` **Blockers:** Production retention/security owner sign-off (non-blocking for local dev)

## Phase 1: Project hierarchy and test catalog

**Depends:** 0. **Workspaces:** persistence, application, API.

- [x] Add `projects`, `project_node_types`/rules, `project_nodes`, `test_cases`, `automation_bindings`.
- [x] Enforce stable keys, unique siblings, same-project parent, no cycles, parent depth-change protection, and archive-not-delete.
- [x] Implement project-tree and test-case create/get/list APIs and external tag binding/resolution (`GET /api/v1/mvp/automation-bindings/resolve`).
- [x] Test duplicates, cycles, cross-project links, archived nodes and tag resolution.
      **Done:** Test case appears in correct hierarchy and resolves by tag. **Commit/evidence:** `23e8c28` (`0002_project_catalog.sql`, `0006_phase1_to_4_hardening.sql`, `mvp-routes.test.ts`, `phases-1-to-4.integration.mjs`) **Blockers:** None (production auth deferred to Phase 9)

## Phase 2: Execution history and test data

**Depends:** 1. **Workspaces:** persistence, application, API.

- [x] Add `execution_batches`, `scenario_runs`, `scenario_attempts`, `step_results`, `test_data_sets`, `test_data_versions`.
- [x] Pin project, test case, environment, CI ID, Git SHA, tags, example row, duration and immutable data version/reference.
- [x] Implement lifecycle/step ingestion, full-column idempotency (with JSONB casting), terminal immutability, and cursor history APIs.
- [x] Test parallel scenarios, Scenario Outline examples, duplicate/out-of-order events, retries and interruptions.
      **Done:** Batch with retries retains every attempt and step. **Commit/evidence:** `23e8c28` (`0003_execution_history.sql`, `0006_phase1_to_4_hardening.sql`, `mvp-routes.test.ts`, `phases-1-to-4.integration.mjs`) **Blockers:** None (production auth deferred to Phase 9)

## Phase 3: Document requests and comparison links

**Depends:** 2. **Workspaces:** persistence, application, API.

- [x] Add `document_requests` with attempt FK, document type, source, mode (`fetch-only` first), correlation ID, payload reference/hash, status/deadline.
- [x] Add nullable `document_request_id` and `scenario_attempt_id` to existing `comparison_runs` without breaking legacy rows.
- [ ] Add explicit `baseline_assignments` if needed; reject ambiguity and pin approved revision. _(Deferred per D08 — explicit `baseline_version_id` used in MVP.)_
- [x] Extend submission API transactionally, preserving existing create/get/list and idempotency.
- [x] Test multiple PDFs per scenario, missing/ambiguous baselines, duplicates and legacy compatibility.
      **Done:** One attempt has two document requests and separate comparisons. **Commit/evidence:** `23e8c28` (`0004_document_links.sql`, `0006_phase1_to_4_hardening.sql`, `run-service.test.mjs`, `run-routes.test.ts`, `phases-1-to-4.integration.mjs`) **Blockers:** None (`baseline_assignments` intentionally deferred per D08)

## Phase 4: Immutable artifact storage and evidence

**Depends:** 3. **Workspaces:** artifact-storage, application, persistence.

- [x] Implement `LocalArtifactStorage` behind `ArtifactStoragePort` with content-hash keys, SHA-256, byte size, symlink protection, and atomic write/publish.
- [x] Reuse `artifacts`; add immutable `evidence_links` with single-owner constraint and purpose (`pdf`, `report`, `screenshot`, `log`, `payload`, `other`).
- [x] Handle identical retries, conflicting content, orphan cleanup (`cleanupOrphans()`), and DB-failure rollback cleanup.
- [x] Test concurrent writes, read-after-restart, hashes, path traversal, symlink rejection, multi-kind payloads and missing files.
      **Done:** PDF survives restart, verifies by hash and links to the correct run. **Commit/evidence:** `23e8c28` (`0005_evidence_links.sql`, `0006_phase1_to_4_hardening.sql`, `local-storage.test.ts`, `mvp-routes.test.ts`, `phases-1-to-4.integration.mjs`) **Blockers:** None (production auth deferred to Phase 9)

## Phase 5: PostgreSQL worker orchestration

**Depends:** 3–4. **Workspaces:** worker, jobs, persistence, application, source-connectors.

- [x] Add lease owner/token/expiry, retry metadata and due-work/stale-lease indexes; define allowed transitions.
- [x] Claim using short `FOR UPDATE SKIP LOCKED` transactions, fencing, lease heartbeat/release, and recovery; no DB transaction during external I/O.
- [x] Poll local source with bounded retries/backoff, clock-skew-safe PostgreSQL `next_poll_at`, and absolute deadline.
- [x] Persist retrieved artifact, sync linked `document_requests`/`document_request_attempts`, and transition queued/waiting → `running`; do not mark completed before comparison.
- [x] Test two workers, stale lease, restart, late/missing/invalid PDF, storage failure and timeout.
      **Done:** Queued run retrieves a published PDF and reaches `running` once with artifact reference. **Commit/evidence:** `a9eca12` (`0007_worker_leases.sql`, `job-store.ts`, `packages/jobs`, `worker.test.ts`, `worker-and-findings.integration.mjs`) **Blockers:** None

## Phase 6: PDF comparison and findings

**Depends:** 5. **Workspaces:** pdf-engine, worker, persistence, artifact-storage.

- [x] Implement deterministic MVP comparison (`pdfjs-dist@6.5.438`): PDF validation, page count and extracted text, with pinned `ignoreWhitespace` option.
- [x] Add immutable `comparison_findings` and versioned comparison settings (`engineVersion: 'mvp-text-v1'`); create repeatable JSON report artifact with bounded findings/excerpts.
- [x] Persist `running → completed` with `match`/`mismatch`, summary, evidence links and timestamps; processing errors use `failed`.
- [x] Test identical, changed text, whitespace toggle, missing/extra pages, corrupt/encrypted PDF, page-limit, truncation cap and repeatability.
      **Done:** Matching and mismatching PDFs produce persisted verdicts and evidence. **Commit/evidence:** `a9eca12` (`0008_comparison_findings.sql`, `packages/pdf-engine`, `comparator.test.ts`, `worker-and-findings.integration.mjs`) **Blockers:** None

## Phase 7: External automation ingestion contracts (backend-only)

**Depends:** 2–6. **Workspaces:** contracts, application, API.

> **Scope boundary:** This repository is the sole backend. Do **not** add Cucumber runner code, feature files, step definitions, hooks, or Cucumber runtime dependencies here. Actual Cucumber hooks/plugins live in the external automation repository and integrate over HTTP.

- [x] Define versioned, framework-agnostic ingestion/comparison/event schemas in `packages/contracts` and HTTP integration docs (using stable external tags such as `@qe_case_...` and structured events).
- [x] Verify and harden endpoints for batch start/finish, scenario/attempt start/finish, step results, document requests, and linked comparison submission/polling.
- [x] Enforce non-blocking per-test completion: each `scenario_attempt` may be marked `passed` immediately after its automation steps succeed and its comparison is queued — without waiting for the entire batch or background PDF comparison to finish. Background worker updates only `comparison_runs`, `document_requests`, and `comparison_findings`.
- [x] Pass correlation ID, environment, CI ID, Git revision and immutable data reference; never log generation secrets.
- [x] Test Scenario Outline example keys, parallel runs, duplicate/retried events, retries, interrupted batches, and independent per-attempt completion while the batch remains `running`.
      **Done:** External automation clients have stable, versioned HTTP contracts to report a linked batch → attempt (`passed` immediately) → document request → queued comparison without blocking on the batch. **Commit/evidence:** Phase 7–8 commit (`packages/contracts`, `docs/automation-ingestion-api.md`, `apps/api/src/mvp-routes.ts`, `apps/api/src/run-routes.ts`, `contracts.test.ts`, `phases-7-to-8.integration.mjs`) **Blockers:** None (production auth deferred to Phase 9)

## Phase 8: Reporting and evidence APIs

**Depends:** 2–7. **Workspaces:** persistence, application, API.

- [x] Add searchable log/evidence metadata APIs and reporting indexes (`0009_reporting_indexes.sql`; `execution_events` already exists in `0003`); keep large files external.
- [x] Implement hierarchy summaries, scenario history, run details, step results, findings and evidence downloads.
- [x] Add project/node/test/status/environment/date filters and stable pagination.
- [x] Expose **live, unmerged status** per attempt immediately while batches are still running (`automationStatus`, `comparisonStatus`, `comparisonVerdict`) so the dashboard always displays the actual state (e.g., `passed` + `queued`/`waiting`/`running` → `completed (match|mismatch)` / `failed` / `timed_out`) without mixing verdict and execution status.
- [x] Define/test totals, pass/fail/blocked, latest/past run and comparison match rate without overwriting `scenario_attempts.status` on a later PDF mismatch.
      **Done:** APIs support hierarchy, history, run detail, logs, evidence panels and live status display from mockup. **Commit/evidence:** Phase 7–8 commit (`0009_reporting_indexes.sql`, `packages/application/src/reporting.ts`, `packages/persistence/src/reporting-store.ts`, `apps/api/src/reporting-routes.ts`, `reporting-routes.test.ts`, `phases-7-to-8.integration.mjs`) **Blockers:** None (production auth deferred to Phase 9)

## Phase 9: Minimal frontend and security

**Depends:** 8. **Workspaces:** React/TypeScript frontend, security, API.

- [ ] Build project → feature → scenario tree, filters, scenario runs, details, logs and evidence screens.
- [ ] Display actual per-test automation status (`passed`, etc.) alongside live/final PDF comparison status and verdict (`queued`/`running`/`match`/`mismatch`/`failed`/`timed_out`) without waiting for the batch to finish.
- [ ] Add accessible navigation, deep links, loading/empty/error states and refresh; backend owns aggregates.
- [ ] Implement centralized authentication and project-scoped authorization **before non-loopback deployment**; protect artifacts.
- [ ] Test access isolation, IDOR, unauthorized downloads, browser navigation and dashboard counts.
      **Done:** Authorized user views current and past runs/evidence with accurate live status; unauthorized access is denied. **Commit/evidence:** `_____` **Blockers:** `_____`

## Phase 10: MVP validation and release

**Depends:** 0–9.

- [x] Validate fresh database setup, upgrade from `0000`/`0001`, repeated migrations and backup/restore. _(Verified via `scripts/release-test.mjs` and `pg_dump`/`pg_restore` drill.)_
- [x] Run E2E matching, mismatching, delayed/missing PDF, retry, worker crash and parallel scenarios (including independent attempt completion while a batch is still running). _(Verified via `npm run test:e2e` against live compiled API + active worker + PostgreSQL 17.)_
- [ ] Run full lint/typecheck/test/build/format, DB integration, Docker smoke, Windows connector and security checks. _(Linux backend checks + CI Postgres 17 E2E workflow done; Windows connector and Phase 9 security checks remain pending.)_
- [ ] Review retention, redaction, cleanup, resource limits, documentation, demo and known limitations. _(Orphan cleanup script `scripts/cleanup-orphans.mjs` and runbook [`docs/release-testing.md`](release-testing.md) added; retention policy and demo pending.)_
- [ ] Record reproducible MVP sign-off and deployment runbook. _(Backend release-testing runbook ready; final sign-off waits for Phase 9 frontend/security.)_
      **Done:** External automation execution yields immediate attempt status, durable PDF verdict, evidence and accurate historical dashboard entry; all required checks pass. **Commit/evidence:** `docs/release-testing.md`, `scripts/release-test.mjs`, `scripts/cleanup-orphans.mjs`, `.github/workflows/ci.yml` **Blockers:** Phase 9 (frontend/auth) and Windows connector validation if in scope

## Phase tracker

| Phase | Deliverable                            | Status                                                                  | Commit/PR                       |
| ----- | -------------------------------------- | ----------------------------------------------------------------------- | ------------------------------- |
| 0     | Baseline and ERD                       | Complete (local-dev); prod retention/security decisions open (Phase 9+) |                                 |
| 1     | Hierarchy/catalog                      | Complete (local-dev scope; auth deferred to Phase 9)                    | `23e8c28`                       |
| 2     | Execution history/data                 | Complete (local-dev scope; auth deferred to Phase 9)                    | `23e8c28`                       |
| 3     | Document/comparison links              | Complete (local-dev scope; `baseline_assignments` deferred per D08)     | `23e8c28`                       |
| 4     | Artifact storage                       | Complete (local-dev scope; auth deferred to Phase 9)                    | `23e8c28`                       |
| 5     | Worker orchestration                   | Complete (PostgreSQL leases, fencing, recovery, document sync)          | `a9eca12`                       |
| 6     | PDF comparison                         | Complete (`pdfjs-dist` comparator, findings, JSON report artifacts)     | `a9eca12`                       |
| 7     | External ingestion contracts (backend) | Complete (local-dev scope; shared `v1` schemas, docs, non-blocking)     | `04b922b`                       |
| 8     | Reporting APIs                         | Complete (local-dev scope; `0009` indexes, `/api/v1/reports` APIs)      | `04b922b`                       |
| 9     | Frontend/security                      | In progress (dashboard + live SSE/trigger done; auth/RBAC pending)      | `0b3554d`, `d51bd87`            |
| 10    | MVP validation                         | In progress (backend E2E, baseline API & CI done; Phase 9/Windows open) | `50c592e`, `ee65680`, `aa9dd12` |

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

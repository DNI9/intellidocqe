# External Automation Ingestion & Reporting API (v1)

**Contract version:** `v1` (`CONTRACT_VERSION` in `@intellidocqe/contracts`)  
**Scope:** Backend-only, framework-agnostic HTTP integration contract. This repository does **not** include Cucumber runners, feature files, step definitions, hooks, or runtime dependencies. External automation frameworks (Cucumber, Playwright, pytest, custom harnesses, etc.) push execution events to these endpoints over HTTP.

> **Local-dev boundary:** Until centralized authentication and project-scoped authorization are implemented (Phase 9), `/api/v1/mvp`, `/api/v1/comparison-runs`, and `/api/v1/reports` are mounted only when `NODE_ENV !== 'production'` and `HOST` is a loopback address (`127.0.0.1`, `::1`, or `localhost`).

## Non-blocking status model

Each `scenario_attempt` finishes independently as soon as its automation steps succeed and its comparison run is queued. It does **not** wait for the rest of the batch or for background PDF retrieval/comparison:

- **`automationStatus`** (`scenario_attempts.status`): `running` → `passed` | `failed` | `blocked` | `skipped` (owned by the external automation client).
- **`comparisonStatus`** (`comparison_runs.status`): `queued` | `waiting` | `running` | `completed` | `failed` | `timed_out` (owned by the backend worker).
- **`comparisonVerdict`** (`comparison_runs.verdict`): `null` | `match` | `mismatch` (set only when `comparisonStatus === 'completed'`).

These three fields are never merged or overwritten. A completed PDF `mismatch` does **not** retroactively flip a `passed` attempt or a `running` batch. The dashboard displays the real live state immediately (for example, `passed` + `queued` → `passed` + `completed (mismatch)`).

`execution_events` may continue to be appended after an attempt reaches a terminal status (for example, `comparison.queued` or post-hook metadata). `step_results` remain locked once an attempt is terminal (`409`).

## End-to-end ingestion sequence

1. **Resolve test case by stable external tag** (optional if IDs are cached):
   `GET /api/v1/mvp/automation-bindings/resolve?framework=<fw>&repository=<repo>&tag=<tag>`
2. **Create/reuse execution batch** (idempotent by `(project_id, external_run_id)`):
   `POST /api/v1/mvp/execution_batches`
   ```json
   {
     "project_id": "11111111-1111-4111-8111-111111111111",
     "external_run_id": "ci-build-2026-12-31-42",
     "framework": "cucumber-jvm",
     "environment": "qa",
     "git_commit": "abc1234",
     "ci_id": "gh-987654"
   }
   ```
3. **Create/reuse scenario run** (supports Scenario Outline rows via `example_key`):
   `POST /api/v1/mvp/scenario_runs`
   ```json
   {
     "project_id": "11111111-1111-4111-8111-111111111111",
     "batch_id": "<batchId>",
     "test_case_id": "<testCaseId>",
     "example_key": "row-ca-01",
     "external_execution_id": "exec-001",
     "tags": ["@qe_case_policy_issue", "@smoke"]
   }
   ```
4. **Create/reuse scenario attempt** (retries increment `attempt_number`; optionally pin immutable `data_version_id`):
   `POST /api/v1/mvp/scenario_attempts`
   ```json
   {
     "scenario_run_id": "<scenarioRunId>",
     "attempt_number": 1,
     "data_version_id": "<optionalTestDataVersionId>"
   }
   ```
5. **Record step results** (while attempt is `running`):
   `POST /api/v1/mvp/step_results`
   ```json
   {
     "attempt_id": "<attemptId>",
     "sequence_no": 1,
     "name": "Trigger policy issuance PDF",
     "status": "passed",
     "duration_ms": 180
   }
   ```
6. **Create/reuse document request** (`mode: "fetch-only"`, `source_type: "local"`):
   `POST /api/v1/mvp/document_requests`
   ```json
   {
     "attempt_id": "<attemptId>",
     "request_key": "policy-pdf-01",
     "document_type": "policy",
     "source_type": "local",
     "source_reference": "doc_policy_001",
     "mode": "fetch-only",
     "payload_hash": "<optional-sha256-hex>",
     "correlation_id": "corr-001",
     "deadline_at": "2026-12-31T19:00:00.000Z"
   }
   ```
7. **Queue linked comparison run** (optional `Idempotency-Key` header, 8–128 chars `[A-Za-z0-9_-]`):
   `POST /api/v1/comparison-runs`
   ```json
   {
     "baselineVersionId": "<approvedBaselineVersionId>",
     "source": { "type": "local", "documentId": "doc_policy_001" },
     "comparisonOptions": { "ignoreWhitespace": false },
     "timeoutSeconds": 300,
     "scenarioAttemptId": "<attemptId>",
     "documentRequestId": "<documentRequestId>"
   }
   ```
8. **Finish the attempt immediately** (do **not** wait for the batch or PDF worker):
   `POST /api/v1/mvp/scenario_attempts/<attemptId>/finish`
   ```json
   { "status": "passed", "duration_ms": 540 }
   ```
9. **Append safe structured events** (allowed both during and after attempt completion):
   `POST /api/v1/mvp/execution_events`
   ```json
   {
     "attempt_id": "<attemptId>",
     "event_key": "evt-cmp-queued-01",
     "event_type": "comparison.queued",
     "safe_metadata": { "comparisonRunId": "<comparisonRunId>" }
   }
   ```
10. **Finish the batch when all scenarios in the run finish** (optional for interrupted runs, which stay `running` until explicitly finalized):
    `POST /api/v1/mvp/execution_batches/<batchId>/finish`
    ```json
    { "status": "passed" }
    ```

## Evidence uploads

Upload raw binary evidence (`pdf`, `report`, `screenshot`, `log`, `payload`, `other`, up to 20 MB) to:

- `POST /api/v1/mvp/evidence-upload/:attemptId?kind=<kind>`
- `POST /api/v1/mvp/evidence-upload/:ownerType/:ownerId?kind=<kind>` where `ownerType` is `attempt`, `document-request`, or `comparison-run`.

## Idempotency and retries

- Re-posting identical catalog, batch, run, attempt, step, event, document-request, or evidence payloads returns `200` with the existing row. Conflicting content under the same unique key returns `409`.
- `POST /api/v1/comparison-runs` deduplicates by `Idempotency-Key` (`200` on identical payload hash, `409` on hash mismatch).
- For retried scenarios, create a new `scenario_attempts` row with `attempt_number + 1`. All prior attempts and steps remain preserved.
- For interrupted batches, previously finished attempts remain `passed`/`failed` and visible immediately via the reporting APIs.

## Security & redaction rules

- Never send API keys, bearer tokens, passwords, or raw sensitive customer payloads in `execution_events.safe_metadata`, `step_results.error_message`, or tags.
- Keep large binaries out of PostgreSQL; upload them via evidence endpoints so they are stored content-addressed under `ARTIFACT_STORAGE_DIR` and verified by SHA-256.
- All Zod schemas in `@intellidocqe/contracts` are strict (`z.strictObject`), rejecting unknown properties with `400`.

## Reporting and evidence APIs (`/api/v1/reports`)

| Method | Path                                            | Query parameters                                                                                                                               | Purpose                                                                                           |
| ------ | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `GET`  | `/api/v1/reports/projects/:projectId/summary`   | `environment`, `from`, `to`, `includeArchived`                                                                                                 | Project & recursive hierarchy rollup of automation counts, comparison counts, and `matchRate`.    |
| `GET`  | `/api/v1/reports/projects/:projectId/history`   | `testCaseId`, `nodeId` (subtree), `batchId`, `environment`, `automationStatus`, `comparisonStatus`, `verdict`, `from`, `to`, `limit`, `cursor` | Keyset-paginated scenario attempts with linked comparison statuses and verdicts kept unmerged.    |
| `GET`  | `/api/v1/reports/attempts/:attemptId`           | —                                                                                                                                              | Full attempt detail: head, recursive `nodePath`, steps, document requests, comparisons, evidence. |
| `GET`  | `/api/v1/reports/attempts/:attemptId/events`    | `eventType`, `from`, `to`, `limit`, `cursor`                                                                                                   | Searchable keyset-paginated execution event log (includes post-attempt events).                   |
| `GET`  | `/api/v1/reports/comparisons/:runId`            | `pageNo`, `severity`, `limit`, `offset`                                                                                                        | Comparison detail with filtered/paginated `comparison_findings` and evidence download metadata.   |
| `GET`  | `/api/v1/reports/evidence/:evidenceId/download` | —                                                                                                                                              | Streams artifact bytes with `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.      |

`matchRate` is computed strictly over completed comparisons (`match / (match + mismatch)`), or `null` when none have completed yet. `bigint` fields (`durationMs`, `sizeBytes`) are serialized as decimal strings in JSON responses.

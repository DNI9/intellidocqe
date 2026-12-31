# IntelliDocQE MVP ERD and schema contract

**Status:** Migrations `0000`–`0009` implemented and verified on PostgreSQL 17. Existing SQL migrations are authoritative.

## Existing physical schema

| Table               | Primary key | Important fields / constraints                                                                                                                                    |
| ------------------- | ----------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `artifacts`         | `id uuid`   | `storage_key` unique, SHA-256 lowercase hex, nonnegative size, immutable metadata                                                                                 |
| `baselines`         | `id uuid`   | Nonblank name, creation timestamp                                                                                                                                 |
| `baseline_versions` | `id uuid`   | `baseline_id` FK, positive version, `artifact_id` FK, unique `(baseline_id,version)`, immutable                                                                   |
| `comparison_runs`   | `id uuid`   | `baseline_version_id` FK, source type/reference, JSONB settings, deadline, status, verdict, polling, generated/report artifact FKs, optional idempotency key/hash |

Existing indexes: run creation time/ID, baseline version, unique nonnull idempotency key. Existing terminal runs and pinned inputs are protected by triggers. `source_type` currently permits only `local`. Preserve migrations `0000_database_foundation.sql` and `0001_run_api.sql`.

## Target relationships

```mermaid
erDiagram
  PROJECTS ||--o{ PROJECT_NODES : owns
  PROJECT_NODES o|--o{ PROJECT_NODES : parent
  PROJECTS ||--o{ TEST_CASES : owns
  PROJECT_NODES ||--o{ TEST_CASES : categorizes
  TEST_CASES ||--o{ AUTOMATION_BINDINGS : maps
  PROJECTS ||--o{ EXECUTION_BATCHES : contains
  EXECUTION_BATCHES ||--o{ SCENARIO_RUNS : contains
  TEST_CASES ||--o{ SCENARIO_RUNS : defines
  SCENARIO_RUNS ||--o{ SCENARIO_ATTEMPTS : retries
  SCENARIO_ATTEMPTS ||--o{ STEP_RESULTS : reports
  TEST_DATA_SETS ||--o{ TEST_DATA_VERSIONS : versions
  TEST_DATA_VERSIONS o|--o{ SCENARIO_ATTEMPTS : pins
  SCENARIO_ATTEMPTS ||--o{ DOCUMENT_REQUESTS : requests
  DOCUMENT_REQUESTS o|--o{ COMPARISON_RUNS : compared_by
  BASELINES ||--o{ BASELINE_VERSIONS : revisions
  BASELINE_VERSIONS ||--o{ COMPARISON_RUNS : pinned_by
  ARTIFACTS ||--o{ EVIDENCE_LINKS : referenced_by
  COMPARISON_RUNS ||--o{ COMPARISON_FINDINGS : produces
```

## Proposed table contracts

| Table                  | Core columns                                                                                                                                                               | Keys / integrity                                                                                                      |
| ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `projects`             | `id uuid`, `project_key text`, `name`, `archived_at timestamptz NULL`                                                                                                      | PK ID; unique project key                                                                                             |
| `project_node_types`   | `id uuid`, `project_id uuid`, `type_key`, `label`, `parent_type_id uuid NULL`, `sort_order int`                                                                            | FK project; unique `(project_id,type_key)`; allowed parent type within same project                                   |
| `project_nodes`        | `id uuid`, `project_id uuid`, `node_type_id uuid`, `parent_id uuid NULL`, `node_key`, `name`, `sort_order`, `archived_at NULL`                                             | Project-scoped composite FKs; unique sibling key including root; no cycles; `(project_id,parent_id,sort_order)` index |
| `test_cases`           | `id uuid`, `project_id uuid`, `node_id uuid`, `case_key`, `title`, `priority`, `archived_at NULL`                                                                          | Unique `(project_id,case_key)`; node must belong to project                                                           |
| `automation_bindings`  | `id uuid`, `test_case_id uuid`, `framework`, `repository_key`, `scenario_key`, `tag`                                                                                       | Unique `(framework,repository_key,scenario_key)`; stable tag binding                                                  |
| `test_data_sets`       | `id uuid`, `project_id uuid`, `data_key`, `name`                                                                                                                           | Unique `(project_id,data_key)`                                                                                        |
| `test_data_versions`   | `id uuid`, `data_set_id uuid`, `version int`, `schema_version`, `payload_hash`, `payload_artifact_id uuid NULL`, `safe_metadata jsonb`                                     | Unique `(data_set_id,version)`; immutable; sensitive payload outside DB                                               |
| `execution_batches`    | `id uuid`, `project_id uuid`, `framework`, `external_run_id`, `environment`, `git_sha`, `status`, `started_at`, `finished_at NULL`                                         | Scoped external run uniqueness; index `(project_id,started_at DESC,id DESC)`                                          |
| `scenario_runs`        | `id uuid`, `batch_id uuid`, `test_case_id uuid`, `external_scenario_id`, `example_key NULL`, `started_at`                                                                  | Same-project batch/test case; NULL-safe unique `(batch_id,external_scenario_id,example_key)`                          |
| `scenario_attempts`    | `id uuid`, `scenario_run_id uuid`, `attempt_no int`, `test_data_version_id uuid NULL`, `payload_hash NULL`, `status`, `started_at`, `finished_at NULL`, `duration_ms NULL` | Unique `(scenario_run_id,attempt_no)`; append retries                                                                 |
| `step_results`         | `id uuid`, `attempt_id uuid`, `sequence_no int`, `name`, `status`, `duration_ms NULL`, `error_summary NULL`                                                                | Unique `(attempt_id,sequence_no)`                                                                                     |
| `document_requests`    | `id uuid`, `attempt_id uuid`, `document_type`, `source_type`, `mode`, `correlation_id NULL`, `payload_hash NULL`, `payload_artifact_id NULL`, `status`, `deadline_at`      | `fetch_only` MVP; correlation scoped by source/project                                                                |
| `baseline_assignments` | `id uuid`, `test_case_id uuid`, `document_type`, `baseline_id uuid`, `criteria jsonb`, `priority int`, `active bool`                                                       | No ambiguous active matches; optional in MVP                                                                          |
| `evidence_links`       | `id uuid`, `artifact_id uuid`, `attempt_id NULL`, `document_request_id NULL`, `comparison_run_id NULL`, `kind`                                                             | CHECK exactly one owner FK; owner indexes                                                                             |
| `execution_events`     | `id uuid`, `attempt_id uuid`, `event_key`, `event_type`, `safe_metadata jsonb`, `occurred_at`                                                                              | Unique `(attempt_id,event_key)`                                                                                       |
| `comparison_findings`  | `id uuid`, `comparison_run_id uuid`, `sequence_no int`, `page_no NULL`, `category`, `severity`, `summary`, `details jsonb NULL`                                            | Unique `(comparison_run_id,sequence_no)`                                                                              |

**Later additive changes:** Nullable `comparison_runs.document_request_id` and `scenario_attempt_id` FKs; nullable project/document type/key on legacy `baselines`. Do not backfill guessed relationships. Worker leases are separate future migration.

## Invariants and examples

- Project hierarchy is a **tree**; no multiple parents. Each test case has one primary node. Cross-cutting categories use tags.
- Cucumber stable tag `@qe_case_PNC_NB_001` binds to test case `PNC-NB-001`. A Scenario Outline example row is a distinct logical scenario run; retries append attempt rows.
- One scenario attempt can generate zero, one or several document requests. Each document can have its own pinned comparison run.
- A completed comparison with `mismatch` is not a processing failure. Scenario status and comparison verdict are distinct.
- Never delete historical execution data when catalog entities are archived. Use RESTRICT/NO ACTION and explicit retention procedures.
- Enforce same-project relationships with composite FKs or transactional checks; UUID FK alone does not enforce project isolation.
- Use explicit `baseline_version_id` in MVP; ambiguous baseline assignments must fail.

# Baseline Management API (`/api/v1/baselines`)

**Contract version:** `v1` (`@intellidocqe/contracts`)  
**Scope:** Loopback-only in non-production (`NODE_ENV !== 'production'` and `HOST` is `127.0.0.1`, `::1`, or `localhost`) until Phase 9 centralized authentication and RBAC land.

Manages logical golden PDF baselines (`baselines`) and immutable approved revisions (`baseline_versions`). Automatic baseline assignment rules (`baseline_assignments`) remain deferred per **D08**; `POST /api/v1/comparison-runs` continues to pin an explicit `baselineVersionId`.

## Endpoints

| Method | Path                                                         | Body / Query                                                            | Response                                                                                              |
| ------ | ------------------------------------------------------------ | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `POST` | `/api/v1/baselines`                                          | `{ name, projectId?, documentType? }`                                   | `201` with `Location` header; `422 PROJECT_NOT_FOUND` for unknown `projectId`                         |
| `GET`  | `/api/v1/baselines`                                          | `projectId?`, `documentType?`, `includeArchived?`, `limit?`, `cursor?`  | `200 { items, nextCursor }` with `versionCount` and `latestVersion`                                   |
| `GET`  | `/api/v1/baselines/:baselineId`                              | —                                                                       | `200` baseline summary; `404` if missing                                                              |
| `POST` | `/api/v1/baselines/:baselineId/archive`                      | —                                                                       | `200` archived baseline (idempotent; preserves all revisions and historical comparison runs)          |
| `GET`  | `/api/v1/baselines/:baselineId/versions`                     | —                                                                       | `200 { items }` ordered by `version DESC`; `404` if baseline missing                                  |
| `POST` | `/api/v1/baselines/:baselineId/versions`                     | `{ artifactId, version? }`                                              | `201 { version, reusedArtifact }`; `404` baseline missing; `422` artifact missing; `409` dup version  |
| `POST` | `/api/v1/baselines/:baselineId/versions/upload`              | Raw `application/pdf` (up to `20mb`), optional `?version=<positiveInt>` | `201 { version, reusedArtifact }`; `415 INVALID_PDF`; `409` version/artifact conflict; orphan cleanup |
| `GET`  | `/api/v1/baselines/:baselineId/versions/:versionId`          | —                                                                       | `200` revision metadata; `404` if missing or belongs to another baseline                              |
| `GET`  | `/api/v1/baselines/:baselineId/versions/:versionId/download` | —                                                                       | `200` PDF bytes (`application/pdf`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`)     |

## Versioning & Immutability

- Revisions in `baseline_versions` are immutable (`immutable_baseline_versions` trigger) and timestamped with `approved_at`.
- When `version` is omitted on creation/upload, PostgreSQL allocates `MAX(version) + 1` inside a transaction locking the parent `baselines` row (`SELECT ... FOR UPDATE`).
- Re-uploading identical PDF bytes as a new revision is allowed and reuses the existing content-addressed `artifacts` row (`reusedArtifact: true`).
- `artifact.sizeBytes` is serialized as a decimal string in JSON responses.
- Legacy baselines created before `0010_baseline_metadata.sql` have `projectId: null`, `documentType: null`, and `archivedAt: null`, and remain fully readable.

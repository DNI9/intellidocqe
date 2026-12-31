# Phases 1-4 implementation status

**Not complete / not ready to apply to production.** This is an incremental implementation draft against the uploaded archive.

## Added

- SQL-first migrations `0002` through `0005` and journal entries.
- Drizzle table declarations for catalog, executions, requests, evidence.
- Content-addressed local PDF storage adapter and basic tests.

## Required before completion

- Review and test drafted repository and loopback-only REST endpoints; replace generic CRUD with transactional domain services and explicit idempotency as necessary.
- Transactional idempotency and safe retry/finalization rules; enforce test-data project ownership.
- Validate artifact metadata/evidence transactions and loopback-only upload/download against PostgreSQL; add crash-recovery and authorization tests.
- PostgreSQL integration tests (including migration twice, cycle, cross-project links, legacy runs).
- Run Node 26 workspace lint/typecheck/test/build/format and fix all failures.
- Review symlink and concurrent-write hardening in artifact storage.

Do not mark phases 1-4 complete in MVP_DEVELOPMENT_GUIDE.md until all acceptance criteria pass.

## Verification performed in this environment

- `git apply --check` against the uploaded ZIP: passed.
- Node built-in migration journal/structure tests: 2 passed. These do **not** execute SQL against PostgreSQL.
- Local artifact storage smoke test: concurrent identical writes, restart read, traversal rejection passed.
- Full npm installation blocked by Node 24 vs required Node 26 and npm registry HTTP 403; no TypeScript, lint, PostgreSQL, API or full test suite results are claimed.

## API draft

Loopback-only development route `/api/v1/mvp/:resource` exposes strict create, list (100 max), get, and selective archive/finish operations. It is **not production-ready**; authorization, pagination, robust idempotency, historical query semantics, and complete lifecycle enforcement remain.

### Artifact development configuration

Set `ARTIFACT_STORAGE_DIR` to a dedicated private local directory. When configured on a loopback-bound development API, `POST /api/v1/mvp/evidence-upload/:attemptId` accepts raw `application/pdf` (20 MB limit) and `GET /api/v1/mvp/evidence-download/:evidenceId` verifies the SHA-256 digest before returning PDF bytes. These endpoints are **not** enabled for network-facing production.

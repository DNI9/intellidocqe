# Phase 1-4 follow-up: idempotency and verification

## Added

- Natural-key idempotency for `execution_batches`, `scenario_runs`, `scenario_attempts`, `document_requests`, and `execution_events`.
- Concurrent duplicate submissions return the existing row with HTTP 200. A new submission returns HTTP 201.
- A conflicting replay returns HTTP 409, rather than silently changing a historical record.
- PostgreSQL integration test for concurrent duplicate batch submissions, conflicting payloads, and distinct external run IDs.

## Required validation

Run this against a disposable PostgreSQL 17 database **after migrations 0002-0005 are applied**:

```powershell
npm run lint
npm run typecheck
npm test
npm run build
npm run format:check
npm run test:db --workspace=@intellidocqe/persistence
```

## Still requiring review before production

- The generic MVP CRUD endpoints are loopback-development only; replace with project-scoped authenticated application services before exposure.
- Historical pagination, complete retry state machine, artifact orphan cleanup and durable audit/retention policies remain.
- Add end-to-end API tests and PostgreSQL tests for hierarchy cycles, cross-project links, multiple documents, and evidence recovery.

Do not mark phases complete solely on passing the prior patch's tests. This follow-up changes runtime behavior.

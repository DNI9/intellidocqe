# Comparison-run API: local development

The comparison-run API is a core feature, not behind a feature flag or a separate
shared bearer token. Until centralized authentication and authorization are
implemented, the API is **available only in development/test when the HTTP
server binds to loopback** (`HOST=127.0.0.1` or `::1`). Production never mounts
these routes. Do not expose the development API on a shared network.

Set `HOST=127.0.0.1` and `DATABASE_URL` in the ignored root `.env`, start
PostgreSQL 17 and run `npm run db:migrate --workspace=@intellidocqe/persistence`.
Start the API with `npm run dev:api`. No token or feature flag is needed.

- `POST /api/v1/comparison-runs`: JSON `{ "baselineVersionId": "UUID", "source":
{ "type": "local", "documentId": "invoice-001" }, "comparisonOptions":
{ "ignoreWhitespace": false }, "timeoutSeconds": 300 }` (plus optional
  `"scenarioAttemptId"` and `"documentRequestId"` UUIDs to link a Phase 3
  document request; `documentRequestId` requires its matching
  `scenarioAttemptId`, otherwise 422). Returns 201 with `Location`, or 404 for
  an unknown baseline revision. Optional `Idempotency-Key` (8–128 URL-safe
  characters) returns 200 on identical retries and 409 when reused for
  different input.
- `GET /api/v1/comparison-runs/:runId`: 200 or 404.
- `GET /api/v1/comparison-runs?status=queued&limit=20&cursor=...`: descending
  cursor pagination. Pass back the opaque `nextCursor` from the previous page.

Run `npm run test:db --workspace=@intellidocqe/persistence` against a disposable
database. This phase creates queued records only: no PDF retrieval, worker
execution, or comparison is triggered.

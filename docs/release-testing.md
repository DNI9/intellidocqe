# Backend Release Testing Runbook

**Scope:** Local/staging backend release verification (API, active worker, PostgreSQL 17, `LocalArtifactStorage`). Frontend UI and centralized auth/RBAC are tracked separately in Phase 9.

> **Security boundary:** `loadApiConfig()` intentionally blocks `LOCAL_DOCUMENT_API_ENABLED=true`, `ARTIFACT_STORAGE_DIR`, and the `/api/v1/{mvp,comparison-runs,reports}` routes when `NODE_ENV=production` or `HOST` is non-loopback. Keep [compose.production.yaml](../compose.production.yaml) strict until Phase 9 authentication lands.

## 1. Automated release-test suite

With PostgreSQL 17 running (for example `docker compose --profile local-db up -d --wait db`):

```sh
export DATABASE_URL="postgresql://intellidocqe:<password>@127.0.0.1:5433/intellidocqe_dev"
npm run lint
npm run typecheck
npm test
npm run test:unit --workspace=@intellidocqe/application
npm run db:migrate --workspace=@intellidocqe/persistence
npm run db:migrate --workspace=@intellidocqe/persistence
npm run test:db --workspace=@intellidocqe/persistence
npm run test:e2e
npm run format:check
```

`npm run test:e2e` ([scripts/release-test.mjs](../scripts/release-test.mjs)) creates and drops disposable databases on the target Postgres 17 instance (never polluting `intellidocqe_dev`) and verifies:

1. **Legacy upgrade (`0000`–`0001` → `0009`)**: seeds `queued`, `completed/match`, `completed/mismatch`, `failed`, and `timed_out` legacy runs, runs migrations twice, and confirms rows, pinned inputs, verdicts, and nullable Phase 3 links remain intact.
2. **Fresh migration idempotency**: applies `0000`–`0009` twice cleanly.
3. **Readiness & liveness**: `GET /health` (`200`) and `GET /ready` (`200` with `database: "ok"`, `storage: "ok"`; `503` when a configured dependency fails).
4. **Live HTTP + active worker lifecycle**: catalog/hierarchy, tag resolution, non-blocking attempt completion (`passed` immediately while batch stays `running` and comparison is `queued`/`waiting`), post-attempt `execution_events` (`201`), post-attempt `step_results` rejected (`409`), `Idempotency-Key` replay (`200`) and conflict (`409`), atomic PDF publication, evidence download (`no-store`, `nosniff`, SHA-256 verified).
5. **Failure & concurrency paths**: mismatch + paginated `comparison_findings` + `matchRate`, corrupt PDF (`failed`), missing PDF past deadline (`timed_out`), Scenario Outline `example_key` rows, retry `attempt_number: 2`, and `WORKER_CONCURRENCY=2`.
6. **Worker crash recovery**: `SIGKILL` mid-lease followed by a replacement worker recovering the stale lease and completing once.
7. **Orphan cleanup**: runs [scripts/cleanup-orphans.mjs](../scripts/cleanup-orphans.mjs) and confirms unreferenced files and stale shard temp files are removed while referenced artifacts remain intact.
8. **Graceful shutdown**: `SIGTERM` on API and worker exits with code `0`.

## 2. Orphan artifact cleanup CLI

```sh
DATABASE_URL="postgresql://..." \
ARTIFACT_STORAGE_DIR="/path/to/artifacts" \
ORPHAN_MAX_TEMP_AGE_MS=3600000 \
npm run cleanup:orphans
```

Prints a JSON summary (`referencedCount`, `removedOrphanCount`, `removedTempCount`, file keys). Never logs `DATABASE_URL`. Schedule periodically via cron/CI once retention policy is finalized.

## 3. Backup & restore drill (PostgreSQL 17 + artifacts)

```sh
# 1. Backup
pg_dump --format=custom --no-owner --no-acl "$DATABASE_URL" > intellidocqe.dump
cp -a "$ARTIFACT_STORAGE_DIR" ./artifacts-backup

# 2. Restore into a fresh database
createdb -h 127.0.0.1 -p 5433 -U intellidocqe intellidocqe_restore
pg_restore --no-owner --no-acl --exit-on-error \
  -d "postgresql://intellidocqe:<password>@127.0.0.1:5433/intellidocqe_restore" \
  intellidocqe.dump

# 3. Verify API /ready and report/evidence checksums against restored DB + backup dir
```

## 4. Known MVP limitations (deferred)

- **Phase 9 (Frontend & security):** Centralized auth, project-scoped RBAC, non-loopback API exposure, stripping internal `storageKey` from `/api/v1/reports` responses, and React dashboard UI.
- **Data contracts:** `z.iso.datetime()` query filters accept UTC (`Z`) timestamps only (matching `document_requests.deadline_at`).
- **Baselines:** Explicit `baseline_version_id` is pinned on submission (`baseline_assignments` deferred per D08).
- **Platform:** Windows local-folder connector path semantics require separate validation on a Windows host if Windows runners are in scope.
- **Container memory:** [compose.production.yaml](../compose.production.yaml) defaults `worker` `mem_limit` to `256m`; tune via `WORKER_MEMORY_LIMIT` when comparing large multi-page PDFs.

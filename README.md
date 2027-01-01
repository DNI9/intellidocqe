# IntelliDocQE backend

Backend for IntelliDocQE: an Express API, PostgreSQL-leased worker, PostgreSQL 17 persistence (Drizzle + SQL-first migrations), immutable local artifact storage, deterministic PDF comparator (`pdfjs-dist`), and `v1` HTTP APIs.

Until centralized authentication lands (Phase 9), all functional routes (`/api/v1/{mvp,baselines,comparison-runs,reports}`), `/openapi.json`, and the Scalar UI (`/docs`) are mounted **only** when `NODE_ENV !== 'production'` and `HOST` is a loopback address (`127.0.0.1`, `::1`, or `localhost`).

## Prerequisites

- **Node.js** >= 22 (`.nvmrc` targets `26.13.1`) and **npm** >= 10
- **Docker** (with Compose v2) for local PostgreSQL 17 and optional pgAdmin

## Quickstart (full local backend)

1. **Install dependencies (backend and web workspaces):**

   ```sh
   npm ci
   ```

2. **Create your local `.env`:**

   ```sh
   cp .env.example .env
   ```

   To run the **full API + active worker** (instead of `/health`-only API + idle worker), uncomment these three lines in `.env` (keep `HOST=127.0.0.1`):

   ```env
   DATABASE_URL=postgresql://intellidocqe:local_dev_only@127.0.0.1:5433/intellidocqe_dev
   ARTIFACT_STORAGE_DIR=./local-artifacts
   LOCAL_DOCUMENT_API_ENABLED=true
   ```

   If your PostgreSQL password contains reserved URL characters (like `@`), percent-encode them in `DATABASE_URL` (e.g., `%40`). See `.env.example` for all worker tuning and Compose override variables.

3. **Start PostgreSQL 17 (and optional pgAdmin):**

   ```sh
   docker compose --profile local-db up -d --wait db pgadmin
   ```

   Host tools connect to `127.0.0.1:5433` (`intellidocqe_dev`). pgAdmin is at `http://127.0.0.1:5050` and connects internally to `db:5432`.

4. **Apply database migrations:**

   ```sh
   npm run db:migrate --workspace=@intellidocqe/persistence
   ```

5. **Create local document/artifact folders (if not already present):**

   ```sh
   mkdir -p local-documents local-artifacts
   ```

   Both directories are ignored by Git.

6. **Start the API and worker:**

   ```sh
   npm run dev
   ```

   Or run them separately in two terminals:

   ```sh
   npm run dev:api
   npm run dev:worker
   ```

   App changes reload automatically. Restart after editing shared packages under `packages/`.

7. **Start the web UI (optional, separate terminal):**

   ```sh
   npm run dev:web
   ```

   `npm run dev` only starts the API and worker. The Vite dev server binds to `http://127.0.0.1:5173` and proxies `/health`, `/ready`, `/api`, `/openapi.json`, and `/docs` to `http://127.0.0.1:3000` (override with `VITE_API_PROXY_TARGET`).

8. **Verify everything is running:**
   - Web UI (when `npm run dev:web` is running): `http://127.0.0.1:5173`
   - Liveness: `curl http://127.0.0.1:3000/health` → `{"status":"ok"}`
   - Readiness: `curl http://127.0.0.1:3000/ready` → `{"status":"ready","database":"ok","storage":"ok"}` (or `unconfigured` when `DATABASE_URL` / `ARTIFACT_STORAGE_DIR` are unset)
   - Interactive API docs (Scalar UI): `http://127.0.0.1:3000/docs`
   - Live OpenAPI 3.1 spec: `http://127.0.0.1:3000/openapi.json`

## API specs & docs

When running in non-production loopback mode, open **`http://127.0.0.1:3000/docs`** for the interactive Scalar UI (with live request testing and code samples). The committed OpenAPI 3.1 specification lives in [`docs/openapi.json`](docs/openapi.json) — regenerate it after changing contracts or routes:

```sh
npm run openapi:generate
```

Vitest fails if `docs/openapi.json` drifts from `@intellidocqe/contracts`.

## Local PDF acquisition (development only)

When `LOCAL_DOCUMENT_API_ENABLED=true` and `HOST=127.0.0.1` (non-production only), the API reads generated PDFs from `LOCAL_DOCUMENT_DIR` (default `./local-documents`):

1. Check status: `GET http://127.0.0.1:3000/api/v1/documents/run-123/status` → `PENDING`.
2. Write the PDF to `local-documents/run-123.pdf.tmp`, close it, then atomically rename it to `run-123.pdf` in the same folder.
3. Recheck status (`READY`), then fetch `GET http://127.0.0.1:3000/api/v1/documents/run-123/content` (returns PDF bytes, or `202` with `Retry-After` while pending).

Only simple document IDs (`A-Z`, `a-z`, digits, `_`, `-`) are accepted. Symlinks, invalid PDF headers, and files exceeding `MAX_DOCUMENT_SIZE_MB` (default `10`, max `100`) are rejected. The connector checks only PDF header bytes; full parsing runs in the worker. This interface is unauthenticated — never expose it beyond trusted local development.

## Checks and tests

```sh
npm run lint
npm run typecheck
npm test
npm run build
npm run format:check
```

Additional commands:

- `npm run format` — apply Prettier formatting.
- `npm run coverage` — Vitest coverage report (`coverage/index.html`).
- `npm run test:unit --workspace=@intellidocqe/application` — application unit tests.
- `npm run test:db --workspace=@intellidocqe/persistence` — PostgreSQL integration tests (requires disposable DB + `DATABASE_URL`).
- `npm run test:e2e` — full HTTP + worker + crash-recovery release suite (requires `DATABASE_URL`).
- `npm run seed` — populate a realistic insurance project, 3-level hierarchy, linked tags, versioned approved PDFs, sample PDFs in `seed-pdfs/`, and historical runs (supports `--with-waiting`, `--no-runs`, `--fresh`).
- `npm run test:workflow` — standalone production workflow trigger & verification script (`scripts/workflow-e2e.mjs`; pass `--keep` to leave realistic match/mismatch data for inspecting the dashboard).
- `npm run cleanup:orphans` — sweep stale temp/unreferenced files in `ARTIFACT_STORAGE_DIR`.
- `npm run build:web` / `npm run typecheck:web` — build or typecheck only `apps/web`.
- `npm run preview --workspace=@intellidocqe/web` — preview the built web UI at `http://127.0.0.1:4173`.
- `npm run start --workspace=@intellidocqe/api` / `npm run start --workspace=@intellidocqe/worker` — run compiled builds.

`npm ci` installs a pre-commit hook (`husky` + `lint-staged`) that runs ESLint and Prettier on staged files. Install scripts are allow-listed per package version in `package.json` (`allowScripts`).

## Docker

```sh
docker compose up --build -d --wait --wait-timeout 60
```

For restart policies and resource limits:

```sh
docker compose -f compose.yaml -f compose.production.yaml up --build -d --wait --wait-timeout 60
```

The API binds to host loopback on port `3000`; put HTTPS in front before public access. The containerized API runs with `NODE_ENV=production`, so unauthenticated dev routes (including `/docs`, `/openapi.json`, and local document endpoints) stay disabled.

## Repository layout

- `apps/api` — Express HTTP runtime (`GET /health`, `GET /ready`, `v1` routes, `/openapi.json`, Scalar `/docs`).
- `apps/worker` — independent PostgreSQL-leased worker runtime (PDF retrieval, comparison, findings).
- `apps/web` — minimal Vite + React dashboard for viewing test runs, PDF comparison diffs, approved PDFs, and test cases (no auth; proxies to `127.0.0.1:3000`).
- `packages/` — shared contracts (`contracts`), domain/application ports, Drizzle persistence, job runner, PDF engine, source/storage adapters, config, and observability.

## Documentation index

- [`docs/openapi.json`](docs/openapi.json) — generated OpenAPI 3.1 contract (browse via `/docs`).
- [`docs/automation-ingestion-api.md`](docs/automation-ingestion-api.md) — `v1` ingestion workflow and non-blocking status model.
- [`docs/baseline-api.md`](docs/baseline-api.md) — baseline CRUD, immutable revisions, and PDF upload/download.
- [`docs/architecture.md`](docs/architecture.md) — package boundaries and development rules.
- [`docs/database.md`](docs/database.md) — PostgreSQL 17 setup, migrations, and schema overview.
- [`docs/erd.md`](docs/erd.md) & [`docs/database-design-decisions.md`](docs/database-design-decisions.md) — ERD and design decisions.
- [`docs/database-migration-plan.md`](docs/database-migration-plan.md) — forward-only migration log (`0000`–`0010`) and procedure.
- [`docs/release-testing.md`](docs/release-testing.md) — E2E release test harness and orphan cleanup runbook.
- [`docs/MVP_DEVELOPMENT_GUIDE.md`](docs/MVP_DEVELOPMENT_GUIDE.md) — phase-by-phase MVP implementation tracker.

## Editor

Open the repository root in VS Code and install the recommended extensions. Files format on save, `.vscode/launch.json` debugs the API/worker/current test after building, and line endings are LF everywhere (`.gitattributes`, `.editorconfig`).

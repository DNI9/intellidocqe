# IntelliDocQE backend

This repository provides the IntelliDocQE backend (Express API, PostgreSQL-leased worker, Drizzle/SQL-first PostgreSQL 17 persistence, immutable local artifact storage, deterministic PDF comparator, and v1 HTTP APIs). All functional APIs are gated to non-production loopback mode until centralized authentication is added (Phase 9).

## Start

Requires Node.js >=22 (`.nvmrc` targets `26.13.1`) and npm >=10. Install Node from [nodejs.org](https://nodejs.org/) or with a version manager that reads `.nvmrc` (for example `fnm use` or `nvm use`).

```sh
npm ci
npm run dev
```

Run separately with `npm run dev:api` or `npm run dev:worker`. The API exposes `GET /health` (liveness) and `GET /ready` (database/storage readiness); the worker runs in active mode when `DATABASE_URL`, `LOCAL_DOCUMENT_DIR`, and `ARTIFACT_STORAGE_DIR` are all set, and idle otherwise. App changes reload automatically. Restart development after changing shared packages.

## Repository

- `apps/api`: Express HTTP runtime.
- `apps/worker`: independent processing runtime.
- `packages/`: shared contracts, business layers and infrastructure boundaries.
- `docs/architecture.md`: package responsibilities and development rules.
- `docs/database.md`: local PostgreSQL setup, Drizzle migrations, and repository tests.

## Configuration

Defaults work without `.env`. Optionally copy `.env.example` to `.env` at the root; process environment takes precedence. CORS entries must be exact HTTP(S) origins without paths, credentials or trailing slashes. Empty CORS configuration allows no cross-origin browser access.

## Checks

```sh
npm run lint
npm run typecheck
npm test
npm run build
npm run format:check
```

Use `npm run format` to apply formatting and `npm run coverage` for a coverage report (`coverage/index.html`). After building, start a runtime with `npm run start --workspace=@intellidocqe/api` or `npm run start --workspace=@intellidocqe/worker`.

`npm ci` installs a pre-commit hook (husky + lint-staged) that runs ESLint and Prettier on staged files. Typecheck and tests still run in CI. Install scripts are allow-listed per package version in `package.json` (`allowScripts`); approve new ones with `npm install-scripts approve <pkg>`.

## Editor

Open the repository root in VS Code and install the recommended extensions. Files format on save. `.vscode/launch.json` debugs the API, the worker or the current test file after building. Line endings are LF everywhere (`.gitattributes`, `.editorconfig`), including on Windows.

## Containers

```sh
docker compose up --build -d --wait --wait-timeout 60
```

For restart policies and resource limits, use both files:

```sh
docker compose -f compose.yaml -f compose.production.yaml up --build -d --wait --wait-timeout 60
```

The API binds to host loopback on port 3000. Put HTTPS in front before public access. Set container environment explicitly in Compose. Resource limits are starting values, not capacity-tested sizing. CI builds both images and smoke-tests `/health` and worker startup.

## Local PDF acquisition (development only)

Set `HOST=127.0.0.1`, `LOCAL_DOCUMENT_API_ENABLED=true`, and `LOCAL_DOCUMENT_DIR` to a dedicated
trusted folder (default `./local-documents`). Start the API with `npm run dev:api`.
The endpoints are disabled by default and cannot be enabled with
`NODE_ENV=production`. The Docker Compose API mounts `./local-documents` read-only;
The local-only endpoints are intended for host-side development, not the
containerized API: the API must bind to loopback when enabled.

Publish `run-123.pdf` by writing `run-123.pdf.tmp` first and renaming it after
closing the writer. Do not publish files through the API. Call:

- `GET /api/v1/documents/run-123/status` for `PENDING` or `READY`.
- `GET /api/v1/documents/run-123/content` for PDF bytes, or HTTP 202 with
  `Retry-After` while pending.

Only simple document IDs (`A-Z`, `a-z`, digits, underscore, hyphen) are accepted.
The connector rejects symlinks, invalid signatures, and oversized files.
`MAX_DOCUMENT_SIZE_MB` defaults to 10 and is limited to 100. This only checks
PDF header bytes; full PDF validation belongs to the PDF engine. This local
endpoint is **not authenticated** and must not be exposed beyond a trusted
local development environment.

## Comparison-run API

See `docs/comparison-run-api.md` for the local-development create/get/list API. It does not trigger PDF processing.

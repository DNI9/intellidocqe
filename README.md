# IntelliDocQE backend

This repository provides the IntelliDocQE backend and database foundations. The API and worker do not yet use the database.

## Start

Requires Node.js 26.13.1 (LTS, pinned in `.nvmrc`) and npm 11.x. `engine-strict` makes `npm ci` fail on other versions. Install Node from [nodejs.org](https://nodejs.org/) or with a version manager that reads `.nvmrc` (for example `fnm use` or `nvm use`).

```sh
npm ci
npm run dev
```

Run separately with `npm run dev:api` or `npm run dev:worker`. The API exposes `GET /health`; the worker stays idle until processing is implemented. App changes reload automatically. Restart development after changing shared packages.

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

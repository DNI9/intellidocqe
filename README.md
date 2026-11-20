# IntelliDocQE backend

This repository currently provides the IntelliDocQE backend foundation only. Product features are intentionally not implemented.

## Start

Requires Node.js 26.13.1 and npm 11.x.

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

Use `npm run format` to apply formatting. After building, start a runtime with `npm run start --workspace=@intellidocqe/api` or `npm run start --workspace=@intellidocqe/worker`.

## Containers

```sh
docker compose up --build -d --wait --wait-timeout 60
```

For restart policies and resource limits, use both files:

```sh
docker compose -f compose.yaml -f compose.production.yaml up --build -d --wait --wait-timeout 60
```

The API binds to host loopback on port 3000. Put HTTPS in front before public access. Set container environment explicitly in Compose. Resource limits are starting values, not capacity-tested sizing. Container execution remains unverified in this environment.

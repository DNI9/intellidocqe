# Structure and rules

One backend repository, two runtimes. API and worker compose shared packages; packages do not import application entrypoints.

| Location                     | Responsibility                               |
| ---------------------------- | -------------------------------------------- |
| `apps/api`                   | HTTP routes, middleware and response mapping |
| `apps/worker`                | Worker startup and processing composition    |
| `packages/domain`            | Business entities, invariants and rules      |
| `packages/application`       | Framework-independent use cases and ports    |
| `packages/contracts`         | Shared schemas and API contracts             |
| `packages/persistence`       | Database schemas and repository adapters     |
| `packages/jobs`              | Queue integration and handlers               |
| `packages/pdf-engine`        | PDF processing, used only by the worker      |
| `packages/source-connectors` | Document-source adapters                     |
| `packages/artifact-storage`  | Artifact-storage adapters                    |
| `packages/security`          | Authentication and authorization             |
| `packages/config`            | Validated runtime configuration              |
| `packages/observability`     | Logging and telemetry helpers                |

Configuration, logging, runtime bootstrap, and the persistence foundation are implemented. The API and worker do not yet use persistence.

## Development rules

1. Implement one small behaviour with tests. Do not fill unused packages or add speculative interfaces.
2. Keep routes thin. Put business rules in domain and orchestration in application.
3. Infrastructure implements application/domain ports, never the reverse. Keep dependencies acyclic.
4. Express belongs only in the API; PDF processing belongs only in the worker.
5. Import workspace package exports, not another package's source files. Add dependencies to their owning workspace and commit the root lockfile.
6. Use strict types, explicit error handling and plain dependency arguments. Avoid DI frameworks and generic base classes.
7. Keep secrets, request bodies and credentials out of logs. Comments should explain non-obvious constraints, not narrate code.
8. Run the root checks before merging. Changes to shared contracts need review by both runtime owners.

`/health` reports process liveness only. It does not imply authentication, dependency readiness or production readiness.

## Development-only local document acquisition

`packages/application` defines the document source port and acquisition service.
`packages/source-connectors` implements the local filesystem adapter. The API
composition root enables the connector only when explicitly configured outside
production; routes never access the filesystem directly. See README for the
atomic file publication protocol and API endpoints. This does not create runs,
trigger generation, or perform PDF comparisons.

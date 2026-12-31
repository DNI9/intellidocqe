# Database foundation

The database layer targets PostgreSQL 17 and one client per deployment. Migrations `0000`–`0010` are used by both the Express API and the PostgreSQL-leased worker when configured with `DATABASE_URL`.

## Local setup

Use the repository's pinned Node/npm versions from the repository root. When
applying this patch for the first time, run `npm install` and commit the updated
`package-lock.json`. Use `npm ci` once the lockfile is updated.

1. Start the existing development services:

   ```sh
   docker compose --profile local-db up -d --wait db pgadmin
   ```

2. Add `DATABASE_URL` to the ignored root `.env`, using `.env.example` as a
   template. Match the PostgreSQL password used by Compose and percent-encode
   it if it includes URL-reserved characters (for example, `@` becomes `%40`).
   Host tools use `127.0.0.1:5433`. In pgAdmin, use `db:5432`.
3. Apply migrations and exercise the repository against the local PostgreSQL
   database. The test rolls back its fixtures. Do not point these tools at production.

   ```sh
   npm run db:migrate --workspace=@intellidocqe/persistence
   npm run test:db --workspace=@intellidocqe/persistence
   npm run db:studio --workspace=@intellidocqe/persistence
   ```

The migration runner uses Drizzle's migration journal and records applied
migrations. Run it in a single deployment step, not on API or worker startup.
Re-running it against the same database after a successful migration is safe.
If the schema was created by an older patch outside this journal, use a fresh
local database. Do not drop an existing database or volume to force the migration.

## Schema and repositories

- `artifacts`: immutable object locator, SHA-256 and byte count. Store files
  outside PostgreSQL using immutable keys or version-specific locators.
- `baselines` and `baseline_versions`: logical golden documents and immutable
  approved revisions. Register approvals through trusted code; drafts and the
  approval workflow are not part of this slice.
- `comparison_runs`: one pinned baseline revision and JSON settings snapshot,
  source correlation ID, polling deadline/progress, output references and result.
  Execution status and comparison verdict are separate. `completed` can have
  `match` or `mismatch`; `failed` and `timed_out` require a failure code instead.

The application package owns the repository interfaces. Persistence provides
`openDatabase()` and `createRepositories()`; the owner of a pool calls `close()`.
New runs start queued. The database prevents mutations of pinned inputs and
terminal runs. It does not claim jobs or govern every nonterminal transition.
It also does not replace storage, approval or deletion authorization.

Reviewed SQL is authoritative for DDL, including triggers and checks. Keep the
Drizzle table mappings synchronized with SQL when adding a migration. Append an
ordered custom SQL migration and corresponding journal entry, or use Drizzle
Kit's custom SQL migration workflow. Do not edit an applied migration or use
`drizzle-kit push` or schema generation to manage this SQL-first history.

import { sql } from 'drizzle-orm';
import type { Database } from './database.js';

/** A constrained SQL repository for the MVP catalog. Identifiers are never supplied by clients. */
const columns = {
  projects: ['project_key', 'name'],
  project_node_types: ['project_id', 'type_key', 'label', 'depth'],
  project_nodes: [
    'project_id',
    'parent_id',
    'node_type_id',
    'node_key',
    'name',
  ],
  test_cases: ['project_id', 'node_id', 'case_key', 'name'],
  automation_bindings: [
    'test_case_id',
    'framework',
    'repository',
    'scenario_key',
    'tag',
  ],
  test_data_sets: ['project_id', 'data_key', 'name'],
  test_data_versions: [
    'data_set_id',
    'version',
    'payload_artifact_id',
    'payload_sha256',
    'schema_version',
  ],
  execution_batches: [
    'project_id',
    'external_run_id',
    'framework',
    'environment',
    'git_commit',
  ],
  scenario_runs: [
    'project_id',
    'batch_id',
    'test_case_id',
    'example_key',
    'external_execution_id',
  ],
  scenario_attempts: ['scenario_run_id', 'attempt_number', 'data_version_id'],
  step_results: [
    'attempt_id',
    'sequence_no',
    'name',
    'status',
    'duration_ms',
    'error_message',
  ],
  execution_events: ['attempt_id', 'event_key', 'event_type', 'safe_metadata'],
  document_requests: [
    'attempt_id',
    'request_key',
    'document_type',
    'source_type',
    'source_reference',
    'mode',
    'payload_artifact_id',
    'correlation_id',
    'deadline_at',
  ],
  document_request_attempts: [
    'document_request_id',
    'attempt_number',
    'operation',
    'status',
    'error_code',
  ],
  evidence_links: [
    'artifact_id',
    'attempt_id',
    'document_request_id',
    'comparison_run_id',
    'kind',
  ],
} as const;
// Stable natural keys make automation retries idempotent.
const replayKeys = {
  execution_batches: ['project_id', 'external_run_id'],
  scenario_runs: ['batch_id', 'external_execution_id'],
  scenario_attempts: ['scenario_run_id', 'attempt_number'],
  document_requests: ['attempt_id', 'request_key'],
  execution_events: ['attempt_id', 'event_key'],
} as const;
type ReplayResource = keyof typeof replayKeys;
const isReplayResource = (resource: MvpResource): resource is ReplayResource =>
  resource in replayKeys;

export type MvpResource = keyof typeof columns;
export const mvpResources = Object.keys(columns) as MvpResource[];

const tableSql = (resource: MvpResource) =>
  sql`${sql.identifier('intellidocqe')}.${sql.identifier(resource)}`;
const colSql = (name: string) => sql.identifier(name);
export function createMvpStore(db: Database) {
  return {
    async create(
      resource: MvpResource,
      id: string,
      fields: Record<string, unknown>,
    ) {
      const names = Object.keys(fields);
      if (
        names.length === 0 ||
        names.some(
          (name) => !(columns[resource] as readonly string[]).includes(name),
        )
      ) {
        throw new Error('Unexpected resource fields');
      }
      const result = await db.execute(sql`
        INSERT INTO ${tableSql(resource)} (${sql.join(['id', ...names].map(colSql), sql`, `)})
        VALUES (${sql.join(
          [id, ...names.map((name) => fields[name])].map(
            (value) => sql`${value}`,
          ),
          sql`, `,
        )})
        RETURNING *`);
      return result.rows[0] ?? null;
    },
    async createOrReuse(
      resource: MvpResource,
      id: string,
      fields: Record<string, unknown>,
    ) {
      if (!isReplayResource(resource)) {
        return { row: await this.create(resource, id, fields), reused: false };
      }
      const names = Object.keys(fields);
      if (
        names.length === 0 ||
        names.some(
          (name) => !(columns[resource] as readonly string[]).includes(name),
        )
      ) {
        throw new Error('Unexpected resource fields');
      }
      const keys = replayKeys[resource] as readonly string[];
      if (
        keys.some((key) => fields[key] === undefined || fields[key] === null)
      ) {
        throw new Error('Missing replay identity');
      }
      const result = await db.execute(sql`
        INSERT INTO ${tableSql(resource)} (${sql.join(['id', ...names].map(colSql), sql`, `)})
        VALUES (${sql.join(
          [id, ...names.map((name) => fields[name])].map(
            (value) => sql`${value}`,
          ),
          sql`, `,
        )})
        ON CONFLICT DO NOTHING RETURNING *`);
      if (result.rows[0]) return { row: result.rows[0], reused: false };
      const identity = sql.join(
        keys.map(
          (key) => sql`${colSql(key)} IS NOT DISTINCT FROM ${fields[key]}`,
        ),
        sql` AND `,
      );
      const equality = sql.join(
        names.map(
          (name) => sql`${colSql(name)} IS NOT DISTINCT FROM ${fields[name]}`,
        ),
        sql` AND `,
      );
      const found = await db.execute(sql`
        SELECT * FROM ${tableSql(resource)} WHERE ${identity} AND ${equality} LIMIT 1`);
      if (!found.rows[0]) {
        const conflict = new Error('Conflicting idempotent replay');
        Object.assign(conflict, { code: '23505' });
        throw conflict;
      }
      return { row: found.rows[0], reused: true };
    },
    async get(resource: MvpResource, id: string) {
      const result = await db.execute(
        sql`SELECT * FROM ${tableSql(resource)} WHERE id = ${id} LIMIT 1`,
      );
      return result.rows[0] ?? null;
    },
    async list(resource: MvpResource, projectId?: string) {
      // All project-scoped listing goes through an explicit, indexable project relation.
      const projectScoped: readonly MvpResource[] = [
        'projects',
        'project_node_types',
        'project_nodes',
        'test_cases',
        'test_data_sets',
        'execution_batches',
        'scenario_runs',
      ];
      if (projectId && !projectScoped.includes(resource))
        throw new Error('Unsupported project filter');
      const where = !projectId
        ? sql``
        : resource === 'projects'
          ? sql`WHERE id = ${projectId}`
          : sql`WHERE project_id = ${projectId}`;
      const result = await db.execute(
        sql`SELECT * FROM ${tableSql(resource)} ${where} ORDER BY id LIMIT 100`,
      );
      return result.rows;
    },
    async archive(
      resource: 'projects' | 'project_nodes' | 'test_cases',
      id: string,
    ) {
      const result = await db.execute(
        sql`UPDATE ${tableSql(resource)} SET archived_at = COALESCE(archived_at, statement_timestamp()) WHERE id = ${id} RETURNING *`,
      );
      return result.rows[0] ?? null;
    },
    async getEvidenceArtifact(evidenceId: string) {
      const result =
        await db.execute(sql`SELECT a.storage_key, a.sha256, a.size_bytes
        FROM intellidocqe.evidence_links e JOIN intellidocqe.artifacts a ON a.id=e.artifact_id
        WHERE e.id=${evidenceId} LIMIT 1`);
      const row = result.rows[0];
      if (!row) return null;
      return {
        storageKey: String(row['storage_key']),
        sha256: String(row['sha256']),
        sizeBytes: BigInt(String(row['size_bytes'])),
      };
    },
    async registerArtifactAndEvidence(input: {
      artifactId: string;
      storageKey: string;
      sha256: string;
      sizeBytes: bigint;
      evidenceId: string;
      attemptId: string;
      kind: 'pdf';
    }) {
      return db.transaction(async (tx) => {
        await tx.execute(sql`INSERT INTO intellidocqe.artifacts (id, storage_key, sha256, size_bytes)
          VALUES (${input.artifactId}, ${input.storageKey}, ${input.sha256}, ${input.sizeBytes})
          ON CONFLICT (storage_key) DO NOTHING`);
        const found = await tx.execute(
          sql`SELECT id, sha256, size_bytes FROM intellidocqe.artifacts WHERE storage_key=${input.storageKey}`,
        );
        const artifact = found.rows[0];
        if (
          !artifact ||
          artifact['sha256'] !== input.sha256 ||
          BigInt(String(artifact['size_bytes'])) !== input.sizeBytes
        ) {
          throw new Error('Artifact metadata conflict');
        }
        const linked =
          await tx.execute(sql`INSERT INTO intellidocqe.evidence_links
          (id, artifact_id, attempt_id, kind) VALUES
          (${input.evidenceId}, ${String(artifact['id'])}, ${input.attemptId}, ${input.kind}) RETURNING *`);
        return linked.rows[0] ?? null;
      });
    },
    async finishBatch(id: string, status: 'passed' | 'failed' | 'cancelled') {
      const result = await db.execute(
        sql`UPDATE intellidocqe.execution_batches SET status=${status}, finished_at=statement_timestamp() WHERE id=${id} AND status='running' RETURNING *`,
      );
      return result.rows[0] ?? null;
    },
    async finishAttempt(
      id: string,
      status: 'passed' | 'failed' | 'blocked' | 'skipped',
    ) {
      const result = await db.execute(
        sql`UPDATE intellidocqe.scenario_attempts SET status=${status}, finished_at=statement_timestamp() WHERE id=${id} AND status='running' RETURNING *`,
      );
      return result.rows[0] ?? null;
    },
  };
}
export type MvpStore = ReturnType<typeof createMvpStore>;

import type {
  ArtifactKind,
  CatalogStore,
  ProjectTreeNode,
  ResolvedTag,
} from '@intellidocqe/application';
import { sql, type SQL } from 'drizzle-orm';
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
    'ci_id',
  ],
  scenario_runs: [
    'project_id',
    'batch_id',
    'test_case_id',
    'example_key',
    'external_execution_id',
    'tags',
  ],
  scenario_attempts: [
    'scenario_run_id',
    'attempt_number',
    'data_version_id',
    'duration_ms',
  ],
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
    'payload_hash',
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
  step_results: ['attempt_id', 'sequence_no'],
  execution_events: ['attempt_id', 'event_key'],
  document_requests: ['attempt_id', 'request_key'],
  document_request_attempts: ['document_request_id', 'attempt_number'],
} as const;

type ReplayResource = keyof typeof replayKeys;

const isReplayResource = (resource: MvpResource): resource is ReplayResource =>
  resource in replayKeys;

// Full column defaults ensure omitted optional fields are still compared on replay.
const replayDefaults: Record<ReplayResource, Record<string, unknown>> = {
  execution_batches: { git_commit: null, ci_id: null },
  scenario_runs: { example_key: '', tags: [] },
  scenario_attempts: { data_version_id: null, duration_ms: null },
  step_results: { duration_ms: null, error_message: null },
  execution_events: { safe_metadata: {} },
  document_requests: {
    payload_artifact_id: null,
    payload_hash: null,
    correlation_id: null,
  },
  document_request_attempts: { error_code: null },
};

const jsonbColumns = new Set(['safe_metadata', 'tags']);

const runningAttemptOnly = new Set<MvpResource>([
  'step_results',
  'execution_events',
]);

export type MvpResource = keyof typeof columns;
export const mvpResources = Object.keys(columns) as MvpResource[];

export type FinishResult<Row = Record<string, unknown>> =
  | { outcome: 'updated'; row: Row }
  | { outcome: 'not_found' }
  | { outcome: 'conflict' };

export type EvidenceOwner =
  | { attemptId: string; documentRequestId?: never; comparisonRunId?: never }
  | { attemptId?: never; documentRequestId: string; comparisonRunId?: never }
  | { attemptId?: never; documentRequestId?: never; comparisonRunId: string };

export interface MvpListFilter {
  projectId?: string | undefined;
  parentId?: string | null | undefined;
  nodeId?: string | undefined;
  batchId?: string | undefined;
  scenarioRunId?: string | undefined;
  attemptId?: string | undefined;
  dataSetId?: string | undefined;
  documentRequestId?: string | undefined;
  comparisonRunId?: string | undefined;
  status?: string | undefined;
  includeArchived?: boolean | undefined;
  limit?: number | undefined;
  cursor?: { time: Date; id: string } | undefined;
}

const tableSql = (resource: MvpResource) =>
  sql`${sql.identifier('intellidocqe')}.${sql.identifier(resource)}`;
const colSql = (name: string) => sql.identifier(name);

function valueSql(column: string, value: unknown): SQL {
  if (jsonbColumns.has(column)) {
    return sql`${JSON.stringify(value ?? null)}::jsonb`;
  }
  return sql`${value}`;
}

function conflictError(message: string): Error {
  const error = new Error(message);
  Object.assign(error, { code: '23505' });
  return error;
}

function stateConflictError(message: string): Error {
  const error = new Error(message);
  Object.assign(error, { code: '409_STATE' });
  return error;
}

const TIMESTAMP_COLUMNS: Partial<Record<MvpResource, string>> = {
  execution_batches: 'started_at',
  scenario_runs: 'started_at',
  scenario_attempts: 'started_at',
  execution_events: 'occurred_at',
  document_request_attempts: 'occurred_at',
  document_requests: 'requested_at',
  projects: 'created_at',
  project_nodes: 'created_at',
  test_cases: 'created_at',
  test_data_versions: 'created_at',
  evidence_links: 'created_at',
};

const ARCHIVABLE_RESOURCES = new Set<MvpResource>([
  'projects',
  'project_nodes',
  'test_cases',
]);

function ownerColumnsFor(owner: EvidenceOwner): {
  attemptId: string | null;
  documentRequestId: string | null;
  comparisonRunId: string | null;
  column: 'attempt_id' | 'document_request_id' | 'comparison_run_id';
  value: string;
} {
  if (owner.attemptId !== undefined) {
    return {
      attemptId: owner.attemptId,
      documentRequestId: null,
      comparisonRunId: null,
      column: 'attempt_id',
      value: owner.attemptId,
    };
  }
  if (owner.documentRequestId !== undefined) {
    return {
      attemptId: null,
      documentRequestId: owner.documentRequestId,
      comparisonRunId: null,
      column: 'document_request_id',
      value: owner.documentRequestId,
    };
  }
  return {
    attemptId: null,
    documentRequestId: null,
    comparisonRunId: owner.comparisonRunId,
    column: 'comparison_run_id',
    value: owner.comparisonRunId,
  };
}

function buildWhereClauses(
  resource: MvpResource,
  filter: MvpListFilter,
): SQL[] {
  const allowed = new Set<string>(columns[resource]);
  const clauses: SQL[] = [];
  if (filter.projectId) {
    if (resource === 'projects') {
      clauses.push(sql`id = ${filter.projectId}`);
    } else if (allowed.has('project_id')) {
      clauses.push(sql`project_id = ${filter.projectId}`);
    } else {
      throw new Error('Unsupported project filter');
    }
  }
  if (filter.parentId !== undefined) {
    if (!allowed.has('parent_id')) throw new Error('Unsupported parent filter');
    clauses.push(
      filter.parentId === null
        ? sql`parent_id IS NULL`
        : sql`parent_id = ${filter.parentId}`,
    );
  }
  if (filter.nodeId) {
    if (!allowed.has('node_id')) throw new Error('Unsupported node filter');
    clauses.push(sql`node_id = ${filter.nodeId}`);
  }
  if (filter.batchId) {
    if (!allowed.has('batch_id')) throw new Error('Unsupported batch filter');
    clauses.push(sql`batch_id = ${filter.batchId}`);
  }
  if (filter.scenarioRunId) {
    if (!allowed.has('scenario_run_id')) {
      throw new Error('Unsupported scenario run filter');
    }
    clauses.push(sql`scenario_run_id = ${filter.scenarioRunId}`);
  }
  if (filter.attemptId) {
    if (!allowed.has('attempt_id')) {
      throw new Error('Unsupported attempt filter');
    }
    clauses.push(sql`attempt_id = ${filter.attemptId}`);
  }
  if (filter.dataSetId) {
    if (!allowed.has('data_set_id')) {
      throw new Error('Unsupported data set filter');
    }
    clauses.push(sql`data_set_id = ${filter.dataSetId}`);
  }
  if (filter.documentRequestId) {
    if (!allowed.has('document_request_id')) {
      throw new Error('Unsupported document request filter');
    }
    clauses.push(sql`document_request_id = ${filter.documentRequestId}`);
  }
  if (filter.comparisonRunId) {
    if (!allowed.has('comparison_run_id')) {
      throw new Error('Unsupported comparison run filter');
    }
    clauses.push(sql`comparison_run_id = ${filter.comparisonRunId}`);
  }
  if (filter.status) {
    if (
      ![
        'execution_batches',
        'scenario_attempts',
        'step_results',
        'document_requests',
        'document_request_attempts',
      ].includes(resource)
    ) {
      throw new Error('Unsupported status filter');
    }
    clauses.push(sql`status = ${filter.status}`);
  }
  if (ARCHIVABLE_RESOURCES.has(resource) && filter.includeArchived === false) {
    clauses.push(sql`archived_at IS NULL`);
  }
  return clauses;
}

const DOCUMENT_REQUEST_TRANSITIONS: Record<
  string,
  ReadonlySet<'submitted' | 'ready' | 'failed' | 'timed_out'>
> = {
  pending: new Set(['submitted', 'ready', 'failed', 'timed_out']),
  submitted: new Set(['ready', 'failed', 'timed_out']),
};

export function createMvpStore(db: Database) {
  async function findMatchingReplay(
    resource: ReplayResource,
    fields: Record<string, unknown>,
  ): Promise<{ row: Record<string, unknown> } | null> {
    const keys = replayKeys[resource] as readonly string[];
    const defaults = replayDefaults[resource];
    const allCols = columns[resource] as readonly string[];
    const identity = sql.join(
      keys.map(
        (key) => sql`${colSql(key)} IS NOT DISTINCT FROM ${fields[key]}`,
      ),
      sql` AND `,
    );
    const equality = sql.join(
      allCols.map((col) => {
        const expected = col in fields ? fields[col] : defaults[col];
        return sql`${colSql(col)} IS NOT DISTINCT FROM ${valueSql(col, expected)}`;
      }),
      sql` AND `,
    );
    const found = await db.execute(sql`
      SELECT * FROM ${tableSql(resource)} WHERE ${identity} AND ${equality} LIMIT 1`);
    const row = found.rows[0] as Record<string, unknown> | undefined;
    return row ? { row } : null;
  }

  const catalog: CatalogStore = {
    async getProjectTree(
      projectId: string,
      options?: { includeArchived?: boolean },
    ): Promise<ProjectTreeNode[] | null> {
      const includeArchived = options?.includeArchived ?? false;
      const projectRows = await db.execute(
        sql`SELECT id, archived_at FROM intellidocqe.projects WHERE id = ${projectId} LIMIT 1`,
      );
      if (!projectRows.rows[0]) return null;
      const archivedClause = includeArchived
        ? sql``
        : sql`AND n.archived_at IS NULL`;
      const result = await db.execute(sql`
        SELECT
          n.id,
          n.project_id,
          n.parent_id,
          n.node_key,
          n.name,
          n.archived_at,
          t.id AS type_id,
          t.type_key,
          t.label AS type_label,
          t.depth AS type_depth
        FROM intellidocqe.project_nodes n
        JOIN intellidocqe.project_node_types t ON t.id = n.node_type_id
        WHERE n.project_id = ${projectId} ${archivedClause}
        ORDER BY t.depth ASC, n.node_key ASC, n.id ASC
      `);

      const byId = new Map<string, ProjectTreeNode>();
      for (const raw of result.rows) {
        const node: ProjectTreeNode = {
          id: String(raw['id']),
          projectId: String(raw['project_id']),
          parentId: raw['parent_id'] === null ? null : String(raw['parent_id']),
          nodeKey: String(raw['node_key']),
          name: String(raw['name']),
          archivedAt:
            raw['archived_at'] === null
              ? null
              : new Date(String(raw['archived_at'])),
          nodeType: {
            id: String(raw['type_id']),
            typeKey: String(raw['type_key']),
            label: String(raw['type_label']),
            depth: Number(raw['type_depth']),
          },
          children: [],
        };
        byId.set(node.id, node);
      }

      const roots: ProjectTreeNode[] = [];
      for (const node of byId.values()) {
        if (node.parentId === null) {
          roots.push(node);
        } else {
          const parent = byId.get(node.parentId);
          // When archived nodes are hidden, skip orphaned descendants whose ancestor was archived.
          if (parent) parent.children.push(node);
        }
      }
      return roots;
    },

    async resolveTag(input: {
      framework: string;
      repository: string;
      tag: string;
      includeArchived?: boolean;
    }): Promise<ResolvedTag | null> {
      const includeArchived = input.includeArchived ?? false;
      const found = await db.execute(sql`
        SELECT
          b.id AS binding_id,
          b.framework,
          b.repository,
          b.scenario_key,
          b.tag,
          tc.id AS tc_id,
          tc.project_id,
          tc.node_id,
          tc.case_key,
          tc.name AS tc_name,
          tc.archived_at AS tc_archived_at,
          p.id AS p_id,
          p.project_key,
          p.name AS p_name,
          p.archived_at AS p_archived_at
        FROM intellidocqe.automation_bindings b
        JOIN intellidocqe.test_cases tc ON tc.id = b.test_case_id
        JOIN intellidocqe.projects p ON p.id = tc.project_id
        WHERE b.framework = ${input.framework}
          AND b.repository = ${input.repository}
          AND b.tag = ${input.tag}
        LIMIT 1
      `);
      const row = found.rows[0];
      if (!row) return null;

      const tcArchived =
        row['tc_archived_at'] === null
          ? null
          : new Date(String(row['tc_archived_at']));
      const pArchived =
        row['p_archived_at'] === null
          ? null
          : new Date(String(row['p_archived_at']));
      if (!includeArchived && (tcArchived !== null || pArchived !== null)) {
        return null;
      }

      const pathResult = await db.execute(sql`
        WITH RECURSIVE path AS (
          SELECT n.id, n.parent_id, n.node_key, n.name, n.archived_at, t.type_key, t.depth
          FROM intellidocqe.project_nodes n
          JOIN intellidocqe.project_node_types t ON t.id = n.node_type_id
          WHERE n.id = ${String(row['node_id'])}
          UNION ALL
          SELECT p.id, p.parent_id, p.node_key, p.name, p.archived_at, t.type_key, t.depth
          FROM intellidocqe.project_nodes p
          JOIN intellidocqe.project_node_types t ON t.id = p.node_type_id
          JOIN path c ON p.id = c.parent_id
        )
        SELECT id, node_key, name, archived_at, type_key, depth
        FROM path
        ORDER BY depth ASC
      `);
      if (
        !includeArchived &&
        pathResult.rows.some((node) => node['archived_at'] !== null)
      ) {
        return null;
      }

      return {
        bindingId: String(row['binding_id']),
        framework: String(row['framework']),
        repository: String(row['repository']),
        scenarioKey: String(row['scenario_key']),
        tag: String(row['tag']),
        testCase: {
          id: String(row['tc_id']),
          projectId: String(row['project_id']),
          nodeId: String(row['node_id']),
          caseKey: String(row['case_key']),
          name: String(row['tc_name']),
          archivedAt: tcArchived,
        },
        project: {
          id: String(row['p_id']),
          projectKey: String(row['project_key']),
          name: String(row['p_name']),
          archivedAt: pArchived,
        },
        nodePath: pathResult.rows.map((node) => ({
          id: String(node['id']),
          nodeKey: String(node['node_key']),
          name: String(node['name']),
          typeKey: String(node['type_key']),
          depth: Number(node['depth']),
        })),
      };
    },
  };

  return {
    ...catalog,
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
          [sql`${id}`, ...names.map((name) => valueSql(name, fields[name]))],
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

      if (runningAttemptOnly.has(resource)) {
        const existingReplay = await findMatchingReplay(resource, fields);
        if (existingReplay) return { row: existingReplay.row, reused: true };
        const attemptId = String(fields['attempt_id']);
        const attemptRes = await db.execute(
          sql`SELECT status FROM intellidocqe.scenario_attempts WHERE id = ${attemptId} LIMIT 1`,
        );
        const attemptRow = attemptRes.rows[0];
        if (!attemptRow) {
          const fkError = new Error('Scenario attempt not found');
          Object.assign(fkError, { code: '23503' });
          throw fkError;
        }
        // Check natural-key conflict before reporting closed-attempt state so conflicting retries get 409.
        const identityCheck = await db.execute(sql`
          SELECT 1 FROM ${tableSql(resource)}
          WHERE ${sql.join(
            keys.map(
              (key) => sql`${colSql(key)} IS NOT DISTINCT FROM ${fields[key]}`,
            ),
            sql` AND `,
          )} LIMIT 1`);
        if (identityCheck.rows[0]) {
          throw conflictError('Conflicting idempotent replay');
        }
        if (attemptRow['status'] !== 'running') {
          throw stateConflictError(
            'Cannot record step or event on terminal attempt',
          );
        }
      }

      const result = await db.execute(sql`
        INSERT INTO ${tableSql(resource)} (${sql.join(['id', ...names].map(colSql), sql`, `)})
        VALUES (${sql.join(
          [sql`${id}`, ...names.map((name) => valueSql(name, fields[name]))],
          sql`, `,
        )})
        ON CONFLICT DO NOTHING RETURNING *`);
      if (result.rows[0]) return { row: result.rows[0], reused: false };
      const matched = await findMatchingReplay(resource, fields);
      if (!matched) {
        throw conflictError('Conflicting idempotent replay');
      }
      return { row: matched.row, reused: true };
    },
    async get(resource: MvpResource, id: string) {
      const result = await db.execute(
        sql`SELECT * FROM ${tableSql(resource)} WHERE id = ${id} LIMIT 1`,
      );
      return result.rows[0] ?? null;
    },
    async list(resource: MvpResource, projectId?: string) {
      const clauses = buildWhereClauses(
        resource,
        projectId ? { projectId } : {},
      );
      const where =
        clauses.length > 0
          ? sql`WHERE ${sql.join(clauses, sql` AND `)}`
          : sql``;
      const result = await db.execute(
        sql`SELECT * FROM ${tableSql(resource)} ${where} ORDER BY id LIMIT 100`,
      );
      return result.rows;
    },
    async listPage(resource: MvpResource, filter: MvpListFilter = {}) {
      const limit = Math.min(Math.max(filter.limit ?? 50, 1), 100);
      const clauses = buildWhereClauses(resource, filter);
      const tsCol = TIMESTAMP_COLUMNS[resource] ?? null;
      if (filter.cursor) {
        if (tsCol) {
          const timeExpr = sql`date_trunc('milliseconds', ${colSql(tsCol)})`;
          clauses.push(
            sql`(${timeExpr} < ${filter.cursor.time} OR (${timeExpr} = ${filter.cursor.time} AND id < ${filter.cursor.id}))`,
          );
        } else {
          clauses.push(sql`id < ${filter.cursor.id}`);
        }
      }
      const where =
        clauses.length > 0
          ? sql`WHERE ${sql.join(clauses, sql` AND `)}`
          : sql``;
      const orderBy = tsCol
        ? sql`ORDER BY date_trunc('milliseconds', ${colSql(tsCol)}) DESC, id DESC`
        : sql`ORDER BY id DESC`;
      const result = await db.execute(
        sql`SELECT * FROM ${tableSql(resource)} ${where} ${orderBy} LIMIT ${limit + 1}`,
      );
      const items = result.rows.slice(0, limit);
      const last = items.at(-1);
      let nextCursor: string | null = null;
      if (result.rows.length > limit && last) {
        const lastTime =
          tsCol && last[tsCol] !== undefined && last[tsCol] !== null
            ? new Date(String(last[tsCol])).toISOString()
            : null;
        nextCursor = Buffer.from(
          JSON.stringify([lastTime, String(last['id'])]),
        ).toString('base64url');
      }
      return { items, nextCursor };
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
    async ownerExists(owner: EvidenceOwner): Promise<boolean> {
      const info = ownerColumnsFor(owner);
      const table =
        info.column === 'attempt_id'
          ? 'scenario_attempts'
          : info.column === 'document_request_id'
            ? 'document_requests'
            : 'comparison_runs';
      const result = await db.execute(
        sql`SELECT 1 FROM ${sql.identifier('intellidocqe')}.${sql.identifier(table)} WHERE id = ${info.value} LIMIT 1`,
      );
      return Boolean(result.rows[0]);
    },
    async getEvidenceArtifact(evidenceId: string) {
      const result =
        await db.execute(sql`SELECT a.storage_key, a.sha256, a.size_bytes, e.kind
        FROM intellidocqe.evidence_links e JOIN intellidocqe.artifacts a ON a.id=e.artifact_id
        WHERE e.id=${evidenceId} LIMIT 1`);
      const row = result.rows[0];
      if (!row) return null;
      return {
        storageKey: String(row['storage_key']),
        sha256: String(row['sha256']),
        sizeBytes: BigInt(String(row['size_bytes'])),
        kind: String(row['kind']) as ArtifactKind,
      };
    },
    async hasArtifactByKey(storageKey: string): Promise<boolean> {
      const result = await db.execute(
        sql`SELECT 1 FROM intellidocqe.artifacts WHERE storage_key = ${storageKey} LIMIT 1`,
      );
      return Boolean(result.rows[0]);
    },
    async listReferencedArtifactKeys(): Promise<Set<string>> {
      const result = await db.execute(
        sql`SELECT storage_key FROM intellidocqe.artifacts`,
      );
      return new Set(result.rows.map((row) => String(row['storage_key'])));
    },
    async registerArtifactAndEvidence(input: {
      artifactId: string;
      storageKey: string;
      sha256: string;
      sizeBytes: bigint;
      evidenceId: string;
      attemptId?: string | undefined;
      documentRequestId?: string | undefined;
      comparisonRunId?: string | undefined;
      kind: ArtifactKind;
    }) {
      const owners = [
        input.attemptId ? { attemptId: input.attemptId } : null,
        input.documentRequestId
          ? { documentRequestId: input.documentRequestId }
          : null,
        input.comparisonRunId
          ? { comparisonRunId: input.comparisonRunId }
          : null,
      ].filter((item): item is EvidenceOwner => item !== null);
      if (owners.length !== 1 || !owners[0]) {
        throw new Error('Exactly one evidence owner is required');
      }
      const owner = ownerColumnsFor(owners[0]);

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
        const artifactId = String(artifact['id']);
        const inserted =
          await tx.execute(sql`INSERT INTO intellidocqe.evidence_links
          (id, artifact_id, attempt_id, document_request_id, comparison_run_id, kind)
          VALUES (${input.evidenceId}, ${artifactId}, ${owner.attemptId}, ${owner.documentRequestId}, ${owner.comparisonRunId}, ${input.kind})
          ON CONFLICT DO NOTHING
          RETURNING *`);
        if (inserted.rows[0]) {
          return { link: inserted.rows[0], reused: false };
        }
        const existing =
          await tx.execute(sql`SELECT * FROM intellidocqe.evidence_links
          WHERE ${colSql(owner.column)} = ${owner.value}
            AND artifact_id = ${artifactId}
            AND kind = ${input.kind}
          LIMIT 1`);
        if (!existing.rows[0]) {
          throw new Error('Evidence link conflict');
        }
        return { link: existing.rows[0], reused: true };
      });
    },
    async finishBatch(
      id: string,
      status: 'passed' | 'failed' | 'cancelled',
    ): Promise<FinishResult> {
      const result = await db.execute(
        sql`UPDATE intellidocqe.execution_batches SET status=${status}, finished_at=statement_timestamp() WHERE id=${id} AND status='running' RETURNING *`,
      );
      if (result.rows[0]) return { outcome: 'updated', row: result.rows[0] };
      const exists = await db.execute(
        sql`SELECT 1 FROM intellidocqe.execution_batches WHERE id=${id} LIMIT 1`,
      );
      return exists.rows[0]
        ? { outcome: 'conflict' }
        : { outcome: 'not_found' };
    },
    async finishAttempt(
      id: string,
      status: 'passed' | 'failed' | 'blocked' | 'skipped',
      durationMs?: number,
    ): Promise<FinishResult> {
      const setDuration =
        durationMs !== undefined ? sql`, duration_ms=${durationMs}` : sql``;
      const result = await db.execute(
        sql`UPDATE intellidocqe.scenario_attempts SET status=${status}, finished_at=statement_timestamp()${setDuration} WHERE id=${id} AND status='running' RETURNING *`,
      );
      if (result.rows[0]) return { outcome: 'updated', row: result.rows[0] };
      const exists = await db.execute(
        sql`SELECT 1 FROM intellidocqe.scenario_attempts WHERE id=${id} LIMIT 1`,
      );
      return exists.rows[0]
        ? { outcome: 'conflict' }
        : { outcome: 'not_found' };
    },
    async transitionDocumentRequest(
      id: string,
      status: 'submitted' | 'ready' | 'failed' | 'timed_out',
    ): Promise<FinishResult> {
      const existing = await db.execute(
        sql`SELECT status FROM intellidocqe.document_requests WHERE id=${id} LIMIT 1`,
      );
      const current = existing.rows[0];
      if (!current) return { outcome: 'not_found' };
      const currentStatus = String(current['status']);
      const allowed = DOCUMENT_REQUEST_TRANSITIONS[currentStatus];
      if (!allowed || !allowed.has(status)) {
        return { outcome: 'conflict' };
      }
      const updated = await db.execute(
        sql`UPDATE intellidocqe.document_requests SET status=${status} WHERE id=${id} AND status=${currentStatus} RETURNING *`,
      );
      if (updated.rows[0]) return { outcome: 'updated', row: updated.rows[0] };
      return { outcome: 'conflict' };
    },
  };
}
export type MvpStore = ReturnType<typeof createMvpStore>;

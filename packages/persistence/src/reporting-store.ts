import type {
  ArtifactKind,
  AttemptDetail,
  AttemptStatus,
  AutomationCounts,
  ComparisonCounts,
  ComparisonDetail,
  ComparisonFinding,
  DocumentRequestAttemptItem,
  EventLogItem,
  EvidenceMetadata,
  FindingSeverity,
  JsonObject,
  LinkedComparisonSummary,
  NodeSummary,
  ProjectEventLogItem,
  ProjectSummary,
  ReportingStore,
  RunStatus,
  RunVerdict,
  ScenarioHistoryItem,
} from '@intellidocqe/application';
import { sql, type SQL } from 'drizzle-orm';
import type { Database } from './database.js';
import { encodeCursor } from './sql-helpers.js';

function emptyAutomation(): AutomationCounts {
  return {
    totalAttempts: 0,
    running: 0,
    passed: 0,
    failed: 0,
    blocked: 0,
    skipped: 0,
  };
}

function emptyComparison(): ComparisonCounts {
  return {
    totalComparisons: 0,
    queued: 0,
    waiting: 0,
    running: 0,
    completed: 0,
    failed: 0,
    timedOut: 0,
    match: 0,
    mismatch: 0,
    matchRate: null,
  };
}

function withMatchRate(counts: ComparisonCounts): ComparisonCounts {
  const denom = counts.match + counts.mismatch;
  return {
    ...counts,
    matchRate: denom > 0 ? Number((counts.match / denom).toFixed(4)) : null,
  };
}

function addAutomation(target: AutomationCounts, src: AutomationCounts): void {
  target.totalAttempts += src.totalAttempts;
  target.running += src.running;
  target.passed += src.passed;
  target.failed += src.failed;
  target.blocked += src.blocked;
  target.skipped += src.skipped;
}

function addComparison(target: ComparisonCounts, src: ComparisonCounts): void {
  target.totalComparisons += src.totalComparisons;
  target.queued += src.queued;
  target.waiting += src.waiting;
  target.running += src.running;
  target.completed += src.completed;
  target.failed += src.failed;
  target.timedOut += src.timedOut;
  target.match += src.match;
  target.mismatch += src.mismatch;
}

function mapEvidenceRow(raw: Record<string, unknown>): EvidenceMetadata {
  const id = String(raw['id']);
  return {
    id,
    artifactId: String(raw['artifact_id']),
    kind: String(raw['kind']) as ArtifactKind,
    storageKey: String(raw['storage_key']),
    sha256: String(raw['sha256']),
    sizeBytes: BigInt(String(raw['size_bytes'])),
    createdAt: new Date(String(raw['created_at'])),
    downloadUrl: `/api/v1/reports/evidence/${id}/download`,
  };
}

export function createReportingStore(db: Database): ReportingStore {
  return {
    async getProjectSummary(projectId, filter = {}) {
      const includeArchived = filter.includeArchived ?? false;
      const projRes = await db.execute(sql`
        SELECT id, project_key, name
        FROM intellidocqe.projects
        WHERE id = ${projectId}
        LIMIT 1
      `);
      const project = projRes.rows[0];
      if (!project) return null;

      const nodeArchivedClause = includeArchived
        ? sql``
        : sql`AND n.archived_at IS NULL`;
      const tcArchivedClause = includeArchived
        ? sql``
        : sql`AND tc.archived_at IS NULL`;

      const attemptClauses: SQL[] = [sql`sr.project_id = ${projectId}`];
      if (filter.environment) {
        attemptClauses.push(sql`b.environment = ${filter.environment}`);
      }
      if (filter.from) {
        attemptClauses.push(sql`a.started_at >= ${filter.from}`);
      }
      if (filter.to) {
        attemptClauses.push(sql`a.started_at <= ${filter.to}`);
      }
      const attemptWhere = sql.join(attemptClauses, sql` AND `);

      const [nodesRes, tcRes, autoRes, cmpRes] = await Promise.all([
        db.execute(sql`
          SELECT
            n.id, n.parent_id, n.node_key, n.name, n.archived_at,
            t.type_key, t.label AS type_label, t.depth
          FROM intellidocqe.project_nodes n
          JOIN intellidocqe.project_node_types t ON t.id = n.node_type_id
          WHERE n.project_id = ${projectId} ${nodeArchivedClause}
          ORDER BY t.depth ASC, n.node_key ASC, n.id ASC
        `),
        db.execute(sql`
          SELECT tc.node_id, COUNT(*)::int AS cnt
          FROM intellidocqe.test_cases tc
          WHERE tc.project_id = ${projectId} ${tcArchivedClause}
          GROUP BY tc.node_id
        `),
        db.execute(sql`
          SELECT
            tc.node_id,
            COUNT(*)::int AS total_attempts,
            COUNT(*) FILTER (WHERE a.status = 'running')::int AS running,
            COUNT(*) FILTER (WHERE a.status = 'passed')::int AS passed,
            COUNT(*) FILTER (WHERE a.status = 'failed')::int AS failed,
            COUNT(*) FILTER (WHERE a.status = 'blocked')::int AS blocked,
            COUNT(*) FILTER (WHERE a.status = 'skipped')::int AS skipped
          FROM intellidocqe.scenario_attempts a
          JOIN intellidocqe.scenario_runs sr ON sr.id = a.scenario_run_id
          JOIN intellidocqe.execution_batches b ON b.id = sr.batch_id
          JOIN intellidocqe.test_cases tc ON tc.id = sr.test_case_id
          WHERE ${attemptWhere}
          GROUP BY tc.node_id
        `),
        db.execute(sql`
          SELECT
            tc.node_id,
            COUNT(*)::int AS total_comparisons,
            COUNT(*) FILTER (WHERE cr.status = 'queued')::int AS queued,
            COUNT(*) FILTER (WHERE cr.status = 'waiting')::int AS waiting,
            COUNT(*) FILTER (WHERE cr.status = 'running')::int AS running,
            COUNT(*) FILTER (WHERE cr.status = 'completed')::int AS completed,
            COUNT(*) FILTER (WHERE cr.status = 'failed')::int AS failed,
            COUNT(*) FILTER (WHERE cr.status = 'timed_out')::int AS timed_out,
            COUNT(*) FILTER (WHERE cr.status = 'completed' AND cr.verdict = 'match')::int AS match,
            COUNT(*) FILTER (WHERE cr.status = 'completed' AND cr.verdict = 'mismatch')::int AS mismatch
          FROM intellidocqe.comparison_runs cr
          JOIN intellidocqe.scenario_attempts a ON a.id = cr.scenario_attempt_id
          JOIN intellidocqe.scenario_runs sr ON sr.id = a.scenario_run_id
          JOIN intellidocqe.execution_batches b ON b.id = sr.batch_id
          JOIN intellidocqe.test_cases tc ON tc.id = sr.test_case_id
          WHERE ${attemptWhere}
          GROUP BY tc.node_id
        `),
      ]);

      const tcByNode = new Map<string, number>();
      for (const row of tcRes.rows) {
        tcByNode.set(String(row['node_id']), Number(row['cnt']));
      }

      const autoByNode = new Map<string, AutomationCounts>();
      for (const row of autoRes.rows) {
        autoByNode.set(String(row['node_id']), {
          totalAttempts: Number(row['total_attempts']),
          running: Number(row['running']),
          passed: Number(row['passed']),
          failed: Number(row['failed']),
          blocked: Number(row['blocked']),
          skipped: Number(row['skipped']),
        });
      }
      const cmpByNode = new Map<string, ComparisonCounts>();
      for (const row of cmpRes.rows) {
        cmpByNode.set(String(row['node_id']), {
          totalComparisons: Number(row['total_comparisons']),
          queued: Number(row['queued']),
          waiting: Number(row['waiting']),
          running: Number(row['running']),
          completed: Number(row['completed']),
          failed: Number(row['failed']),
          timedOut: Number(row['timed_out']),
          match: Number(row['match']),
          mismatch: Number(row['mismatch']),
          matchRate: null,
        });
      }

      const byId = new Map<string, NodeSummary>();
      for (const row of nodesRes.rows) {
        const id = String(row['id']);
        byId.set(id, {
          id,
          parentId: row['parent_id'] === null ? null : String(row['parent_id']),
          nodeKey: String(row['node_key']),
          name: String(row['name']),
          typeKey: String(row['type_key']),
          typeLabel: String(row['type_label']),
          depth: Number(row['depth']),
          archivedAt:
            row['archived_at'] === null
              ? null
              : new Date(String(row['archived_at'])),
          testCaseCount: tcByNode.get(id) ?? 0,
          automation: { ...(autoByNode.get(id) ?? emptyAutomation()) },
          comparison: { ...(cmpByNode.get(id) ?? emptyComparison()) },
          children: [],
        });
      }

      const roots: NodeSummary[] = [];
      for (const node of byId.values()) {
        if (node.parentId === null) {
          roots.push(node);
        } else {
          const parent = byId.get(node.parentId);
          if (parent) parent.children.push(node);
        }
      }

      function rollUp(node: NodeSummary): void {
        for (const child of node.children) {
          rollUp(child);
          node.testCaseCount += child.testCaseCount;
          addAutomation(node.automation, child.automation);
          addComparison(node.comparison, child.comparison);
        }
        node.comparison = withMatchRate(node.comparison);
      }

      let projectTestCases = 0;
      const projectAuto = emptyAutomation();
      const projectCmp = emptyComparison();
      for (const root of roots) {
        rollUp(root);
        projectTestCases += root.testCaseCount;
        addAutomation(projectAuto, root.automation);
        addComparison(projectCmp, root.comparison);
      }

      const summary: ProjectSummary = {
        projectId: String(project['id']),
        projectKey: String(project['project_key']),
        name: String(project['name']),
        testCaseCount: projectTestCases,
        automation: projectAuto,
        comparison: withMatchRate(projectCmp),
        nodes: roots,
      };
      return summary;
    },

    async listHistory(projectId, filter) {
      const limit = Math.min(Math.max(filter.limit, 1), 100);
      const clauses: SQL[] = [sql`sr.project_id = ${projectId}`];

      if (filter.testCaseId) {
        clauses.push(sql`sr.test_case_id = ${filter.testCaseId}`);
      }
      if (filter.nodeId) {
        clauses.push(sql`tc.node_id IN (
          WITH RECURSIVE subtree AS (
            SELECT id FROM intellidocqe.project_nodes WHERE id = ${filter.nodeId} AND project_id = ${projectId}
            UNION ALL
            SELECT n.id FROM intellidocqe.project_nodes n JOIN subtree s ON n.parent_id = s.id
          )
          SELECT id FROM subtree
        )`);
      }
      if (filter.batchId) clauses.push(sql`sr.batch_id = ${filter.batchId}`);
      if (filter.environment) {
        clauses.push(sql`b.environment = ${filter.environment}`);
      }
      if (filter.automationStatus) {
        clauses.push(sql`a.status = ${filter.automationStatus}`);
      }
      if (filter.comparisonStatus || filter.verdict) {
        const cmpSub: SQL[] = [sql`cr.scenario_attempt_id = a.id`];
        if (filter.comparisonStatus) {
          cmpSub.push(sql`cr.status = ${filter.comparisonStatus}`);
        }
        if (filter.verdict) {
          cmpSub.push(sql`cr.verdict = ${filter.verdict}`);
        }
        clauses.push(sql`EXISTS (
          SELECT 1 FROM intellidocqe.comparison_runs cr
          WHERE ${sql.join(cmpSub, sql` AND `)}
        )`);
      }
      if (filter.from) clauses.push(sql`a.started_at >= ${filter.from}`);
      if (filter.to) clauses.push(sql`a.started_at <= ${filter.to}`);
      if (filter.cursor) {
        const timeExpr = sql`date_trunc('milliseconds', a.started_at)`;
        clauses.push(
          sql`(${timeExpr} < ${filter.cursor.time} OR (${timeExpr} = ${filter.cursor.time} AND a.id < ${filter.cursor.id}))`,
        );
      }

      const res = await db.execute(sql`
        SELECT
          a.id AS attempt_id,
          a.attempt_number,
          a.scenario_run_id,
          a.status AS automation_status,
          a.started_at,
          a.finished_at,
          a.duration_ms,
          sr.batch_id,
          sr.test_case_id,
          sr.example_key,
          sr.tags,
          b.environment,
          b.status AS batch_status,
          tc.case_key,
          tc.name AS test_case_name,
          tc.node_id
        FROM intellidocqe.scenario_attempts a
        JOIN intellidocqe.scenario_runs sr ON sr.id = a.scenario_run_id
        JOIN intellidocqe.execution_batches b ON b.id = sr.batch_id
        JOIN intellidocqe.test_cases tc ON tc.id = sr.test_case_id
        WHERE ${sql.join(clauses, sql` AND `)}
        ORDER BY date_trunc('milliseconds', a.started_at) DESC, a.id DESC
        LIMIT ${limit + 1}
      `);

      const pageRows = res.rows.slice(0, limit);
      const attemptIds = pageRows.map((row) => String(row['attempt_id']));
      const comparisonsByAttempt = new Map<string, LinkedComparisonSummary[]>();

      if (attemptIds.length > 0) {
        const cmpRes = await db.execute(sql`
          SELECT
            id, scenario_attempt_id, document_request_id,
            status, verdict, failure_code, created_at, finished_at
          FROM intellidocqe.comparison_runs
          WHERE scenario_attempt_id IN (${sql.join(
            attemptIds.map((id) => sql`${id}`),
            sql`, `,
          )})
          ORDER BY created_at ASC, id ASC
        `);
        for (const row of cmpRes.rows) {
          const aid = String(row['scenario_attempt_id']);
          const list = comparisonsByAttempt.get(aid) ?? [];
          list.push({
            id: String(row['id']),
            documentRequestId:
              row['document_request_id'] === null
                ? null
                : String(row['document_request_id']),
            comparisonStatus: String(row['status']) as RunStatus,
            comparisonVerdict:
              row['verdict'] === null
                ? null
                : (String(row['verdict']) as RunVerdict),
            failureCode:
              row['failure_code'] === null ? null : String(row['failure_code']),
            createdAt: new Date(String(row['created_at'])),
            finishedAt:
              row['finished_at'] === null
                ? null
                : new Date(String(row['finished_at'])),
          });
          comparisonsByAttempt.set(aid, list);
        }
      }

      const items: ScenarioHistoryItem[] = pageRows.map((row) => {
        const attemptId = String(row['attempt_id']);
        return {
          attemptId,
          attemptNumber: Number(row['attempt_number']),
          scenarioRunId: String(row['scenario_run_id']),
          batchId: String(row['batch_id']),
          environment: String(row['environment']),
          batchStatus: String(row['batch_status']),
          testCaseId: String(row['test_case_id']),
          caseKey: String(row['case_key']),
          testCaseName: String(row['test_case_name']),
          nodeId: String(row['node_id']),
          exampleKey: String(row['example_key']),
          tags: Array.isArray(row['tags'])
            ? (row['tags'] as readonly string[])
            : [],
          automationStatus: String(row['automation_status']) as AttemptStatus,
          startedAt: new Date(String(row['started_at'])),
          finishedAt:
            row['finished_at'] === null
              ? null
              : new Date(String(row['finished_at'])),
          durationMs:
            row['duration_ms'] === null
              ? null
              : BigInt(String(row['duration_ms'])),
          comparisons: comparisonsByAttempt.get(attemptId) ?? [],
        };
      });

      const last = items.at(-1);
      const nextCursor =
        res.rows.length > limit && last
          ? encodeCursor(last.startedAt, last.attemptId)
          : null;
      return { items, nextCursor };
    },

    async getAttemptDetail(attemptId) {
      const headRes = await db.execute(sql`
        SELECT
          a.id AS attempt_id,
          a.attempt_number,
          a.status AS automation_status,
          a.started_at AS attempt_started_at,
          a.finished_at AS attempt_finished_at,
          a.duration_ms,
          a.data_version_id,
          dv.data_set_id AS dv_set_id,
          dv.version AS dv_version,
          dv.schema_version AS dv_schema_version,
          dv.payload_sha256 AS dv_sha256,
          sr.id AS sr_id,
          sr.example_key,
          sr.external_execution_id,
          sr.tags,
          b.id AS batch_id,
          b.external_run_id,
          b.framework,
          b.environment,
          b.git_commit,
          b.ci_id,
          b.status AS batch_status,
          b.started_at AS batch_started_at,
          b.finished_at AS batch_finished_at,
          p.id AS project_id,
          p.project_key,
          p.name AS project_name,
          tc.id AS tc_id,
          tc.case_key,
          tc.name AS tc_name,
          tc.node_id
        FROM intellidocqe.scenario_attempts a
        JOIN intellidocqe.scenario_runs sr ON sr.id = a.scenario_run_id
        JOIN intellidocqe.execution_batches b ON b.id = sr.batch_id
        JOIN intellidocqe.projects p ON p.id = sr.project_id
        JOIN intellidocqe.test_cases tc ON tc.id = sr.test_case_id
        LEFT JOIN intellidocqe.test_data_versions dv ON dv.id = a.data_version_id
        WHERE a.id = ${attemptId}
        LIMIT 1
      `);
      const head = headRes.rows[0];
      if (!head) return null;

      const nodePathRes = await db.execute(sql`
        WITH RECURSIVE path AS (
          SELECT n.id, n.parent_id, n.node_key, n.name, t.type_key, t.depth
          FROM intellidocqe.project_nodes n
          JOIN intellidocqe.project_node_types t ON t.id = n.node_type_id
          WHERE n.id = ${String(head['node_id'])}
          UNION ALL
          SELECT p.id, p.parent_id, p.node_key, p.name, t.type_key, t.depth
          FROM intellidocqe.project_nodes p
          JOIN intellidocqe.project_node_types t ON t.id = p.node_type_id
          JOIN path c ON p.id = c.parent_id
        )
        SELECT id, node_key, name, type_key, depth
        FROM path
        ORDER BY depth ASC
      `);

      const stepsRes = await db.execute(sql`
        SELECT id, sequence_no, name, status, duration_ms, error_message
        FROM intellidocqe.step_results
        WHERE attempt_id = ${attemptId}
        ORDER BY sequence_no ASC
      `);

      const reqsRes = await db.execute(sql`
        SELECT
          id, request_key, document_type, source_type, source_reference,
          mode, correlation_id, status, requested_at, deadline_at
        FROM intellidocqe.document_requests
        WHERE attempt_id = ${attemptId}
        ORDER BY requested_at ASC, id ASC
      `);

      const cmpsRes = await db.execute(sql`
        SELECT
          cr.id, cr.document_request_id, cr.status, cr.verdict, cr.failure_code,
          cr.summary, cr.created_at, cr.finished_at,
          (
            SELECT COUNT(*)::int FROM intellidocqe.comparison_findings cf
            WHERE cf.comparison_run_id = cr.id
          ) AS findings_count
        FROM intellidocqe.comparison_runs cr
        WHERE cr.scenario_attempt_id = ${attemptId}
        ORDER BY cr.created_at ASC, cr.id ASC
      `);

      const evRes = await db.execute(sql`
        SELECT
          e.id, e.artifact_id, e.kind, e.created_at,
          a.storage_key, a.sha256, a.size_bytes
        FROM intellidocqe.evidence_links e
        JOIN intellidocqe.artifacts a ON a.id = e.artifact_id
        WHERE e.attempt_id = ${attemptId}
          OR e.document_request_id IN (
            SELECT id FROM intellidocqe.document_requests WHERE attempt_id = ${attemptId}
          )
          OR e.comparison_run_id IN (
            SELECT id FROM intellidocqe.comparison_runs WHERE scenario_attempt_id = ${attemptId}
          )
        ORDER BY e.created_at ASC, e.id ASC
      `);

      const docAttemptsRes = await db.execute(sql`
        SELECT
          dra.id, dra.document_request_id, dra.attempt_number,
          dra.operation, dra.status, dra.error_code, dra.occurred_at
        FROM intellidocqe.document_request_attempts dra
        JOIN intellidocqe.document_requests dr ON dr.id = dra.document_request_id
        WHERE dr.attempt_id = ${attemptId}
        ORDER BY dra.occurred_at ASC, dra.attempt_number ASC, dra.id ASC
      `);

      const documentAttempts: DocumentRequestAttemptItem[] =
        docAttemptsRes.rows.map((row) => ({
          id: String(row['id']),
          documentRequestId: String(row['document_request_id']),
          attemptNumber: Number(row['attempt_number']),
          operation: String(row['operation']) as 'submit' | 'poll' | 'retrieve',
          status: String(row['status']) as 'success' | 'pending' | 'error',
          errorCode:
            row['error_code'] === null ? null : String(row['error_code']),
          occurredAt: new Date(String(row['occurred_at'])),
        }));

      const detail: AttemptDetail = {
        attemptId: String(head['attempt_id']),
        attemptNumber: Number(head['attempt_number']),
        automationStatus: String(head['automation_status']) as AttemptStatus,
        startedAt: new Date(String(head['attempt_started_at'])),
        finishedAt:
          head['attempt_finished_at'] === null
            ? null
            : new Date(String(head['attempt_finished_at'])),
        durationMs:
          head['duration_ms'] === null
            ? null
            : BigInt(String(head['duration_ms'])),
        dataVersion:
          head['data_version_id'] === null
            ? null
            : {
                id: String(head['data_version_id']),
                dataSetId: String(head['dv_set_id']),
                version: Number(head['dv_version']),
                schemaVersion: String(head['dv_schema_version']),
                payloadSha256: String(head['dv_sha256']),
              },
        batch: {
          id: String(head['batch_id']),
          externalRunId: String(head['external_run_id']),
          framework: String(head['framework']),
          environment: String(head['environment']),
          gitCommit:
            head['git_commit'] === null ? null : String(head['git_commit']),
          ciId: head['ci_id'] === null ? null : String(head['ci_id']),
          status: String(head['batch_status']),
          startedAt: new Date(String(head['batch_started_at'])),
          finishedAt:
            head['batch_finished_at'] === null
              ? null
              : new Date(String(head['batch_finished_at'])),
        },
        scenarioRun: {
          id: String(head['sr_id']),
          exampleKey: String(head['example_key']),
          externalExecutionId: String(head['external_execution_id']),
          tags: Array.isArray(head['tags'])
            ? (head['tags'] as readonly string[])
            : [],
        },
        project: {
          id: String(head['project_id']),
          projectKey: String(head['project_key']),
          name: String(head['project_name']),
        },
        testCase: {
          id: String(head['tc_id']),
          caseKey: String(head['case_key']),
          name: String(head['tc_name']),
          nodeId: String(head['node_id']),
        },
        nodePath: nodePathRes.rows.map((row) => ({
          id: String(row['id']),
          nodeKey: String(row['node_key']),
          name: String(row['name']),
          typeKey: String(row['type_key']),
          depth: Number(row['depth']),
        })),
        steps: stepsRes.rows.map((row) => ({
          id: String(row['id']),
          sequenceNo: Number(row['sequence_no']),
          name: String(row['name']),
          status: String(row['status']),
          durationMs:
            row['duration_ms'] === null
              ? null
              : BigInt(String(row['duration_ms'])),
          errorMessage:
            row['error_message'] === null ? null : String(row['error_message']),
        })),
        documentRequests: reqsRes.rows.map((row) => ({
          id: String(row['id']),
          requestKey: String(row['request_key']),
          documentType: String(row['document_type']),
          sourceType: String(row['source_type']),
          sourceReference: String(row['source_reference']),
          mode: String(row['mode']),
          correlationId:
            row['correlation_id'] === null
              ? null
              : String(row['correlation_id']),
          status: String(row['status']),
          requestedAt: new Date(String(row['requested_at'])),
          deadlineAt: new Date(String(row['deadline_at'])),
        })),
        comparisons: cmpsRes.rows.map((row) => ({
          id: String(row['id']),
          documentRequestId:
            row['document_request_id'] === null
              ? null
              : String(row['document_request_id']),
          comparisonStatus: String(row['status']) as RunStatus,
          comparisonVerdict:
            row['verdict'] === null
              ? null
              : (String(row['verdict']) as RunVerdict),
          failureCode:
            row['failure_code'] === null ? null : String(row['failure_code']),
          summary:
            row['summary'] === null ? null : (row['summary'] as JsonObject),
          findingsCount: Number(row['findings_count']),
          createdAt: new Date(String(row['created_at'])),
          finishedAt:
            row['finished_at'] === null
              ? null
              : new Date(String(row['finished_at'])),
        })),
        evidence: evRes.rows.map((row) =>
          mapEvidenceRow(row as Record<string, unknown>),
        ),
        documentAttempts,
      };
      return detail;
    },

    async listAttemptEvents(attemptId, filter) {
      const exists = await db.execute(
        sql`SELECT 1 FROM intellidocqe.scenario_attempts WHERE id = ${attemptId} LIMIT 1`,
      );
      if (!exists.rows[0]) return null;

      const limit = Math.min(Math.max(filter.limit, 1), 100);
      const clauses: SQL[] = [sql`attempt_id = ${attemptId}`];
      if (filter.eventType) {
        clauses.push(sql`event_type = ${filter.eventType}`);
      }
      if (filter.from) clauses.push(sql`occurred_at >= ${filter.from}`);
      if (filter.to) clauses.push(sql`occurred_at <= ${filter.to}`);
      if (filter.cursor) {
        const timeExpr = sql`date_trunc('milliseconds', occurred_at)`;
        clauses.push(
          sql`(${timeExpr} < ${filter.cursor.time} OR (${timeExpr} = ${filter.cursor.time} AND id < ${filter.cursor.id}))`,
        );
      }

      const res = await db.execute(sql`
        SELECT id, attempt_id, event_key, event_type, safe_metadata, occurred_at
        FROM intellidocqe.execution_events
        WHERE ${sql.join(clauses, sql` AND `)}
        ORDER BY date_trunc('milliseconds', occurred_at) DESC, id DESC
        LIMIT ${limit + 1}
      `);
      const pageRows = res.rows.slice(0, limit);
      const items: EventLogItem[] = pageRows.map((row) => ({
        id: String(row['id']),
        attemptId: String(row['attempt_id']),
        eventKey: String(row['event_key']),
        eventType: String(row['event_type']),
        safeMetadata: (row['safe_metadata'] ?? {}) as JsonObject,
        occurredAt: new Date(String(row['occurred_at'])),
      }));
      const last = items.at(-1);
      const nextCursor =
        res.rows.length > limit && last
          ? encodeCursor(last.occurredAt, last.id)
          : null;
      return { items, nextCursor };
    },

    async listProjectEvents(projectId, filter) {
      const exists = await db.execute(
        sql`SELECT 1 FROM intellidocqe.projects WHERE id = ${projectId} LIMIT 1`,
      );
      if (!exists.rows[0]) return null;

      const limit = Math.min(Math.max(filter.limit, 1), 100);
      const clauses: SQL[] = [sql`sr.project_id = ${projectId}`];
      if (filter.eventType) {
        clauses.push(sql`ee.event_type = ${filter.eventType}`);
      }
      if (filter.attemptId) {
        clauses.push(sql`ee.attempt_id = ${filter.attemptId}`);
      }
      if (filter.cursor) {
        const timeExpr = sql`date_trunc('milliseconds', ee.occurred_at)`;
        clauses.push(
          sql`(${timeExpr} < ${filter.cursor.time} OR (${timeExpr} = ${filter.cursor.time} AND ee.id < ${filter.cursor.id}))`,
        );
      }

      const res = await db.execute(sql`
        SELECT
          ee.id,
          ee.attempt_id,
          ee.event_key,
          ee.event_type,
          ee.safe_metadata,
          ee.occurred_at,
          tc.name AS test_case_name,
          a.attempt_number,
          sr.example_key,
          b.environment
        FROM intellidocqe.execution_events ee
        JOIN intellidocqe.scenario_attempts a ON a.id = ee.attempt_id
        JOIN intellidocqe.scenario_runs sr ON sr.id = a.scenario_run_id
        JOIN intellidocqe.execution_batches b ON b.id = sr.batch_id
        JOIN intellidocqe.test_cases tc ON tc.id = sr.test_case_id
        WHERE ${sql.join(clauses, sql` AND `)}
        ORDER BY date_trunc('milliseconds', ee.occurred_at) DESC, ee.id DESC
        LIMIT ${limit + 1}
      `);
      const pageRows = res.rows.slice(0, limit);
      const items: ProjectEventLogItem[] = pageRows.map((row) => ({
        id: String(row['id']),
        attemptId: String(row['attempt_id']),
        eventKey: String(row['event_key']),
        eventType: String(row['event_type']),
        safeMetadata: (row['safe_metadata'] ?? {}) as JsonObject,
        occurredAt: new Date(String(row['occurred_at'])),
        testCaseName: String(row['test_case_name']),
        attemptNumber: Number(row['attempt_number']),
        exampleKey: String(row['example_key']),
        environment: String(row['environment']),
      }));
      const last = items.at(-1);
      const nextCursor =
        res.rows.length > limit && last
          ? encodeCursor(last.occurredAt, last.id)
          : null;
      return { items, nextCursor };
    },

    async getComparisonDetail(runId, filter = {}) {
      const runRes = await db.execute(sql`
        SELECT
          id, baseline_version_id, scenario_attempt_id, document_request_id,
          source_type, source_reference, settings, status, verdict, failure_code,
          summary, generated_artifact_id, report_artifact_id,
          deadline_at, created_at, finished_at
        FROM intellidocqe.comparison_runs
        WHERE id = ${runId}
        LIMIT 1
      `);
      const row = runRes.rows[0];
      if (!row) return null;

      const findingClauses: SQL[] = [sql`comparison_run_id = ${runId}`];
      if (filter.pageNo !== undefined) {
        findingClauses.push(sql`page_no = ${filter.pageNo}`);
      }
      if (filter.severity) {
        findingClauses.push(sql`severity = ${filter.severity}`);
      }
      const findingWhere = sql.join(findingClauses, sql` AND `);
      const limit = Math.min(Math.max(filter.limit ?? 50, 1), 200);
      const offset = Math.max(filter.offset ?? 0, 0);

      const countRes = await db.execute(sql`
        SELECT COUNT(*)::int AS total
        FROM intellidocqe.comparison_findings
        WHERE ${findingWhere}
      `);
      const findingsRes = await db.execute(sql`
        SELECT sequence_no, page_no, category, severity, summary, details
        FROM intellidocqe.comparison_findings
        WHERE ${findingWhere}
        ORDER BY sequence_no ASC
        LIMIT ${limit} OFFSET ${offset}
      `);
      const evRes = await db.execute(sql`
        SELECT e.id, e.artifact_id, e.kind, e.created_at,
               a.storage_key, a.sha256, a.size_bytes
        FROM intellidocqe.evidence_links e
        JOIN intellidocqe.artifacts a ON a.id = e.artifact_id
        WHERE e.comparison_run_id = ${runId}
        ORDER BY e.created_at ASC, e.id ASC
      `);

      const findings: ComparisonFinding[] = findingsRes.rows.map((f) => ({
        sequenceNo: Number(f['sequence_no']),
        pageNo: f['page_no'] === null ? null : Number(f['page_no']),
        category: String(f['category']),
        severity: String(f['severity']) as FindingSeverity,
        summary: String(f['summary']),
        details: f['details'] === null ? null : (f['details'] as JsonObject),
      }));

      const detail: ComparisonDetail = {
        id: String(row['id']),
        baselineVersionId: String(row['baseline_version_id']),
        scenarioAttemptId:
          row['scenario_attempt_id'] === null
            ? null
            : String(row['scenario_attempt_id']),
        documentRequestId:
          row['document_request_id'] === null
            ? null
            : String(row['document_request_id']),
        sourceType: String(row['source_type']),
        sourceReference: String(row['source_reference']),
        settings: row['settings'] as JsonObject,
        comparisonStatus: String(row['status']) as RunStatus,
        comparisonVerdict:
          row['verdict'] === null
            ? null
            : (String(row['verdict']) as RunVerdict),
        failureCode:
          row['failure_code'] === null ? null : String(row['failure_code']),
        summary:
          row['summary'] === null ? null : (row['summary'] as JsonObject),
        generatedArtifactId:
          row['generated_artifact_id'] === null
            ? null
            : String(row['generated_artifact_id']),
        reportArtifactId:
          row['report_artifact_id'] === null
            ? null
            : String(row['report_artifact_id']),
        deadlineAt: new Date(String(row['deadline_at'])),
        createdAt: new Date(String(row['created_at'])),
        finishedAt:
          row['finished_at'] === null
            ? null
            : new Date(String(row['finished_at'])),
        findingsTotal: Number(countRes.rows[0]?.['total'] ?? 0),
        findings,
        evidence: evRes.rows.map((e) =>
          mapEvidenceRow(e as Record<string, unknown>),
        ),
      };
      return detail;
    },
  };
}

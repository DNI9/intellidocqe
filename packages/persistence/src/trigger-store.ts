import type {
  AttemptStatus,
  RunStatus,
  StoredArtifact,
  TriggerResult,
  TriggerStore,
} from '@intellidocqe/application';
import { TriggerError } from '@intellidocqe/application';
import { sql } from 'drizzle-orm';
import type { Database } from './database.js';

type DbExecutor = Pick<Database, 'execute'>;

async function ensureArtifact(
  tx: DbExecutor,
  artifactId: string,
  artifact: StoredArtifact,
): Promise<string> {
  await tx.execute(sql`
    INSERT INTO intellidocqe.artifacts (id, storage_key, sha256, size_bytes)
    VALUES (${artifactId}, ${artifact.storageKey}, ${artifact.sha256}, ${artifact.sizeBytes})
    ON CONFLICT (storage_key) DO NOTHING
  `);
  const found = await tx.execute(sql`
    SELECT id
    FROM intellidocqe.artifacts
    WHERE storage_key = ${artifact.storageKey}
    LIMIT 1
  `);
  const row = found.rows[0];
  if (!row) throw new Error('Failed to register payload artifact');
  return String(row['id']);
}

async function resolveExistingByIdempotency(
  tx: DbExecutor,
  idempotencyKey: string,
  expectedHash: string,
): Promise<TriggerResult | null> {
  const found = await tx.execute(sql`
    SELECT
      cr.id AS comparison_run_id,
      cr.baseline_version_id,
      cr.source_reference,
      cr.status AS comparison_status,
      cr.request_hash,
      cr.scenario_attempt_id AS attempt_id,
      cr.document_request_id,
      dr.status AS document_request_status,
      a.scenario_run_id,
      a.status AS automation_status,
      sr.batch_id,
      sr.project_id,
      b.status AS batch_status
    FROM intellidocqe.comparison_runs cr
    LEFT JOIN intellidocqe.document_requests dr ON dr.id = cr.document_request_id
    LEFT JOIN intellidocqe.scenario_attempts a ON a.id = cr.scenario_attempt_id
    LEFT JOIN intellidocqe.scenario_runs sr ON sr.id = a.scenario_run_id
    LEFT JOIN intellidocqe.execution_batches b ON b.id = sr.batch_id
    WHERE cr.idempotency_key = ${idempotencyKey}
    LIMIT 1
  `);
  const row = found.rows[0];
  if (!row) return null;
  if (String(row['request_hash'] ?? '') !== expectedHash) {
    throw new TriggerError(
      'IDEMPOTENCY_CONFLICT',
      'Idempotency-Key was already used with a different trigger payload',
    );
  }
  if (row['attempt_id'] === null || row['document_request_id'] === null) {
    throw new TriggerError(
      'IDEMPOTENCY_CONFLICT',
      'Idempotency-Key was already used by a standalone comparison run',
    );
  }
  return {
    projectId: String(row['project_id']),
    batchId: String(row['batch_id']),
    scenarioRunId: String(row['scenario_run_id']),
    attemptId: String(row['attempt_id']),
    documentRequestId: String(row['document_request_id']),
    comparisonRunId: String(row['comparison_run_id']),
    baselineVersionId: String(row['baseline_version_id']),
    sourceReference: String(row['source_reference']),
    automationStatus: String(row['automation_status']) as AttemptStatus,
    batchStatus: String(row['batch_status']) as
      | 'running'
      | 'passed'
      | 'failed'
      | 'cancelled',
    documentRequestStatus: String(row['document_request_status']) as
      | 'pending'
      | 'submitted'
      | 'ready'
      | 'failed'
      | 'timed_out',
    comparisonStatus: String(row['comparison_status']) as RunStatus,
    reused: true,
  };
}

function isPgUniqueViolation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const code =
    'code' in error && typeof error.code === 'string'
      ? error.code
      : 'cause' in error &&
          typeof error.cause === 'object' &&
          error.cause !== null &&
          'code' in error.cause &&
          typeof error.cause.code === 'string'
        ? error.cause.code
        : undefined;
  return code === '23505';
}

export function createTriggerStore(db: Database): TriggerStore {
  return {
    async createTriggeredWorkflow({
      trigger,
      ids,
      sourceReference,
      externalRunId,
      externalExecutionId,
      closeBatch,
      deadlineAt,
      idempotencyKey,
      requestHash,
      payloadArtifact,
    }) {
      try {
        return await db.transaction(async (tx) => {
          if (idempotencyKey && requestHash) {
            const existing = await resolveExistingByIdempotency(
              tx,
              idempotencyKey,
              requestHash,
            );
            if (existing) return existing;
          }

          // 1. Resolve test case & project (reject archived entities)
          let testCaseId: string;
          let projectId: string;
          let nodeId: string;
          if (trigger.testCaseId) {
            const found = await tx.execute(sql`
            SELECT tc.id, tc.project_id, tc.node_id, tc.archived_at AS tc_archived, p.archived_at AS p_archived
            FROM intellidocqe.test_cases tc
            JOIN intellidocqe.projects p ON p.id = tc.project_id
            WHERE tc.id = ${trigger.testCaseId}
            LIMIT 1
          `);
            const row = found.rows[0];
            if (
              !row ||
              row['tc_archived'] !== null ||
              row['p_archived'] !== null
            ) {
              throw new TriggerError('TEST_CASE_NOT_FOUND');
            }
            testCaseId = String(row['id']);
            projectId = String(row['project_id']);
            nodeId = String(row['node_id']);
          } else if (trigger.binding) {
            const found = await tx.execute(sql`
            SELECT tc.id, tc.project_id, tc.node_id, tc.archived_at AS tc_archived, p.archived_at AS p_archived
            FROM intellidocqe.automation_bindings b
            JOIN intellidocqe.test_cases tc ON tc.id = b.test_case_id
            JOIN intellidocqe.projects p ON p.id = tc.project_id
            WHERE b.framework = ${trigger.binding.framework}
              AND b.repository = ${trigger.binding.repository}
              AND b.tag = ${trigger.binding.tag}
            LIMIT 1
          `);
            const row = found.rows[0];
            if (
              !row ||
              row['tc_archived'] !== null ||
              row['p_archived'] !== null
            ) {
              throw new TriggerError('TEST_CASE_NOT_FOUND');
            }
            testCaseId = String(row['id']);
            projectId = String(row['project_id']);
            nodeId = String(row['node_id']);
          } else if (trigger.projectKey && trigger.caseKey) {
            const found = await tx.execute(sql`
            SELECT tc.id, tc.project_id, tc.node_id, tc.archived_at AS tc_archived, p.archived_at AS p_archived
            FROM intellidocqe.test_cases tc
            JOIN intellidocqe.projects p ON p.id = tc.project_id
            WHERE p.project_key = ${trigger.projectKey}
              AND tc.case_key = ${trigger.caseKey}
            LIMIT 1
          `);
            const row = found.rows[0];
            if (
              !row ||
              row['tc_archived'] !== null ||
              row['p_archived'] !== null
            ) {
              throw new TriggerError('TEST_CASE_NOT_FOUND');
            }
            testCaseId = String(row['id']);
            projectId = String(row['project_id']);
            nodeId = String(row['node_id']);
          } else {
            throw new TriggerError('INVALID_REQUEST');
          }

          // Verify no ancestor section is archived
          const archivedAncestor = await tx.execute(sql`
          WITH RECURSIVE path AS (
            SELECT id, parent_id, archived_at
            FROM intellidocqe.project_nodes
            WHERE id = ${nodeId}
            UNION ALL
            SELECT p.id, p.parent_id, p.archived_at
            FROM intellidocqe.project_nodes p
            JOIN path c ON p.id = c.parent_id
          )
          SELECT 1 FROM path WHERE archived_at IS NOT NULL LIMIT 1
        `);
          if (archivedAncestor.rows[0]) {
            throw new TriggerError('TEST_CASE_NOT_FOUND');
          }

          // 2. Resolve approved baseline version
          let baselineVersionId: string;
          if (trigger.baselineVersionId) {
            const found = await tx.execute(sql`
            SELECT id FROM intellidocqe.baseline_versions
            WHERE id = ${trigger.baselineVersionId}
            LIMIT 1
          `);
            if (!found.rows[0]) {
              throw new TriggerError('BASELINE_NOT_FOUND');
            }
            baselineVersionId = String(found.rows[0]['id']);
          } else if (trigger.baselineId) {
            const found = trigger.baselineVersion
              ? await tx.execute(sql`
                SELECT id FROM intellidocqe.baseline_versions
                WHERE baseline_id = ${trigger.baselineId}
                  AND version = ${trigger.baselineVersion}
                LIMIT 1
              `)
              : await tx.execute(sql`
                SELECT id FROM intellidocqe.baseline_versions
                WHERE baseline_id = ${trigger.baselineId}
                ORDER BY version DESC
                LIMIT 1
              `);
            if (!found.rows[0]) {
              throw new TriggerError('BASELINE_NOT_FOUND');
            }
            baselineVersionId = String(found.rows[0]['id']);
          } else {
            const matches = await tx.execute(sql`
            SELECT id FROM intellidocqe.baselines
            WHERE project_id = ${projectId}
              AND document_type = ${trigger.documentType}
              AND archived_at IS NULL
            ORDER BY created_at DESC, id DESC
            LIMIT 2
          `);
            if (matches.rows.length === 0) {
              throw new TriggerError(
                'BASELINE_NOT_FOUND',
                `No active approved PDF found for documentType "${trigger.documentType}"`,
              );
            }
            if (matches.rows.length > 1) {
              throw new TriggerError(
                'BASELINE_AMBIGUOUS',
                `Multiple active approved PDFs match documentType "${trigger.documentType}"; pass baselineId or baselineVersionId`,
              );
            }
            const latest = await tx.execute(sql`
            SELECT id FROM intellidocqe.baseline_versions
            WHERE baseline_id = ${String(matches.rows[0]!['id'])}
            ORDER BY version DESC
            LIMIT 1
          `);
            if (!latest.rows[0]) {
              throw new TriggerError(
                'BASELINE_NOT_FOUND',
                'Matching approved PDF has no uploaded version yet',
              );
            }
            baselineVersionId = String(latest.rows[0]['id']);
          }

          // 3. Reuse or create execution batch
          const framework = trigger.binding?.framework ?? 'generic-http';
          await tx.execute(sql`
          INSERT INTO intellidocqe.execution_batches (
            id, project_id, external_run_id, framework, environment, git_commit, ci_id, status
          ) VALUES (
            ${ids.batchId},
            ${projectId},
            ${externalRunId},
            ${framework},
            ${trigger.environment},
            ${trigger.gitCommit ?? null},
            ${trigger.ciId ?? null},
            'running'
          )
          ON CONFLICT (project_id, external_run_id) DO NOTHING
        `);
          const batchRes = await tx.execute(sql`
          SELECT id, status FROM intellidocqe.execution_batches
          WHERE project_id = ${projectId}
            AND external_run_id = ${externalRunId}
          LIMIT 1
        `);
          const batchRow = batchRes.rows[0]!;
          const batchId = String(batchRow['id']);
          let batchStatus = String(batchRow['status']) as
            | 'running'
            | 'passed'
            | 'failed'
            | 'cancelled';

          // 4. Create scenario run
          const tags =
            trigger.tags ?? (trigger.binding ? [trigger.binding.tag] : []);
          await tx.execute(sql`
          INSERT INTO intellidocqe.scenario_runs (
            id, project_id, batch_id, test_case_id, example_key, external_execution_id, tags
          ) VALUES (
            ${ids.scenarioRunId},
            ${projectId},
            ${batchId},
            ${testCaseId},
            ${trigger.exampleKey ?? ''},
            ${externalExecutionId},
            ${JSON.stringify(tags)}::jsonb
          )
        `);

          // 5. Create scenario attempt (+ optional steps)
          await tx.execute(sql`
          INSERT INTO intellidocqe.scenario_attempts (
            id, scenario_run_id, attempt_number, status
          ) VALUES (
            ${ids.attemptId},
            ${ids.scenarioRunId},
            1,
            'running'
          )
        `);
          const steps = trigger.steps ?? [];
          for (let i = 0; i < steps.length; i += 1) {
            const step = steps[i]!;
            await tx.execute(sql`
            INSERT INTO intellidocqe.step_results (
              id, attempt_id, sequence_no, name, status, duration_ms, error_message
            ) VALUES (
              ${ids.newId()},
              ${ids.attemptId},
              ${step.sequenceNo ?? i + 1},
              ${step.name},
              ${step.status},
              ${step.durationMs ?? null},
              ${step.errorMessage ?? null}
            )
          `);
          }

          // 6. Store optional generation payload artifact & create document request
          const payloadArtifactId = payloadArtifact
            ? await ensureArtifact(tx, ids.payloadArtifactId, payloadArtifact)
            : null;
          const correlationId = trigger.correlationId ?? sourceReference;
          await tx.execute(sql`
          INSERT INTO intellidocqe.document_requests (
            id, attempt_id, request_key, document_type, source_type, source_reference,
            mode, payload_artifact_id, payload_hash, correlation_id, status, deadline_at
          ) VALUES (
            ${ids.documentRequestId},
            ${ids.attemptId},
            ${`req-${ids.comparisonRunId.slice(0, 12)}`},
            ${trigger.documentType},
            'local',
            ${sourceReference},
            ${trigger.mode},
            ${payloadArtifactId},
            ${payloadArtifact?.sha256 ?? null},
            ${correlationId},
            'pending',
            ${deadlineAt}
          )
        `);

          // 7. Create queued comparison run (pinned to resolved baseline version)
          await tx.execute(sql`
          INSERT INTO intellidocqe.comparison_runs (
            id, baseline_version_id, source_type, source_reference, settings, status,
            deadline_at, idempotency_key, request_hash, scenario_attempt_id, document_request_id
          ) VALUES (
            ${ids.comparisonRunId},
            ${baselineVersionId},
            'local',
            ${sourceReference},
            ${JSON.stringify({ ignoreWhitespace: trigger.ignoreWhitespace })}::jsonb,
            'queued',
            ${deadlineAt},
            ${idempotencyKey},
            ${requestHash},
            ${ids.attemptId},
            ${ids.documentRequestId}
          )
        `);

          // 8. Record initial workflow.triggered event
          await tx.execute(sql`
          INSERT INTO intellidocqe.execution_events (
            id, attempt_id, event_key, event_type, safe_metadata
          ) VALUES (
            ${ids.eventId},
            ${ids.attemptId},
            ${`trigger:${ids.comparisonRunId}:workflow.triggered`},
            'workflow.triggered',
            ${JSON.stringify({
              comparisonRunId: ids.comparisonRunId,
              sourceReference,
              documentType: trigger.documentType,
              mode: trigger.mode,
              environment: trigger.environment,
            })}::jsonb
          )
        `);

          // 9. Optionally finish attempt immediately (non-blocking default: 'passed')
          if (trigger.automationStatus !== 'running') {
            await tx.execute(sql`
            UPDATE intellidocqe.scenario_attempts
            SET
              status = ${trigger.automationStatus},
              duration_ms = ${trigger.durationMs ?? null},
              finished_at = GREATEST(started_at, statement_timestamp())
            WHERE id = ${ids.attemptId}
          `);
          }

          // 10. Optionally close single-call batch with automation status
          if (
            closeBatch &&
            batchStatus === 'running' &&
            trigger.automationStatus !== 'running'
          ) {
            const nextBatchStatus: 'passed' | 'failed' | 'cancelled' =
              trigger.automationStatus === 'failed' ? 'failed' : 'passed';
            await tx.execute(sql`
            UPDATE intellidocqe.execution_batches
            SET
              status = ${nextBatchStatus},
              finished_at = GREATEST(started_at, statement_timestamp())
            WHERE id = ${batchId}
              AND status = 'running'
          `);
            batchStatus = nextBatchStatus;
          }

          return {
            projectId,
            batchId,
            scenarioRunId: ids.scenarioRunId,
            attemptId: ids.attemptId,
            documentRequestId: ids.documentRequestId,
            comparisonRunId: ids.comparisonRunId,
            baselineVersionId,
            sourceReference,
            automationStatus: trigger.automationStatus,
            batchStatus,
            documentRequestStatus: 'pending',
            comparisonStatus: 'queued',
            reused: false,
          };
        });
      } catch (error) {
        if (idempotencyKey && requestHash && isPgUniqueViolation(error)) {
          const existing = await resolveExistingByIdempotency(
            db,
            idempotencyKey,
            requestHash,
          );
          if (existing) return existing;
        }
        throw error;
      }
    },
  };
}

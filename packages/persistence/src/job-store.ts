import type {
  ClaimedComparisonRun,
  ComparisonJobStore,
  JsonObject,
  RunStatus,
  StoredArtifact,
} from '@intellidocqe/application';
import { sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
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
    SELECT id, sha256, size_bytes
    FROM intellidocqe.artifacts
    WHERE storage_key = ${artifact.storageKey}
    LIMIT 1
  `);
  const row = found.rows[0];
  if (
    !row ||
    String(row['sha256']) !== artifact.sha256 ||
    BigInt(String(row['size_bytes'])) !== artifact.sizeBytes
  ) {
    throw new Error('Artifact metadata conflict');
  }
  return String(row['id']);
}

async function appendDocumentAttempt(
  tx: DbExecutor,
  documentRequestId: string,
  operation: 'submit' | 'poll' | 'retrieve',
  status: 'success' | 'pending' | 'error',
  errorCode: string | null,
): Promise<void> {
  // Compute attempt_number inside the fenced transaction to avoid collisions after lease recovery.
  await tx.execute(sql`
    INSERT INTO intellidocqe.document_request_attempts (
      id, document_request_id, attempt_number, operation, status, error_code
    )
    SELECT
      ${randomUUID()},
      ${documentRequestId},
      COALESCE(MAX(attempt_number), 0) + 1,
      ${operation},
      ${status},
      ${errorCode}
    FROM intellidocqe.document_request_attempts
    WHERE document_request_id = ${documentRequestId}
  `);
}

async function appendAttemptEvent(
  tx: DbExecutor,
  attemptId: string | null,
  eventKey: string,
  eventType: string,
  safeMetadata: JsonObject = {},
): Promise<void> {
  if (!attemptId) return;
  await tx.execute(sql`
    INSERT INTO intellidocqe.execution_events (
      id, attempt_id, event_key, event_type, safe_metadata
    ) VALUES (
      ${randomUUID()},
      ${attemptId},
      ${eventKey},
      ${eventType},
      ${JSON.stringify(safeMetadata)}::jsonb
    )
    ON CONFLICT (attempt_id, event_key) DO NOTHING
  `);
}

async function advanceDocumentRequestIfOpen(
  tx: DbExecutor,
  documentRequestId: string,
  nextStatus: 'submitted' | 'ready' | 'failed' | 'timed_out',
): Promise<void> {
  if (nextStatus === 'submitted') {
    await tx.execute(sql`
      UPDATE intellidocqe.document_requests
      SET status = 'submitted'
      WHERE id = ${documentRequestId}
        AND status = 'pending'
    `);
    return;
  }
  await tx.execute(sql`
    UPDATE intellidocqe.document_requests
    SET status = ${nextStatus}
    WHERE id = ${documentRequestId}
      AND status IN ('pending', 'submitted')
  `);
}

export function createComparisonJobStore(db: Database): ComparisonJobStore {
  return {
    async claimNext({ workerId, leaseSeconds }) {
      const leaseToken = randomUUID();
      return db.transaction(async (tx) => {
        const claimed = await tx.execute(sql`
          WITH candidate AS (
            SELECT id
            FROM intellidocqe.comparison_runs
            WHERE (lease_expires_at IS NULL OR lease_expires_at <= statement_timestamp())
              AND (
                status = 'queued'
                OR (status = 'waiting' AND next_poll_at <= statement_timestamp())
                OR status = 'running'
              )
            ORDER BY COALESCE(next_poll_at, created_at) ASC, created_at ASC, id ASC
            LIMIT 1
            FOR UPDATE SKIP LOCKED
          )
          UPDATE intellidocqe.comparison_runs AS r
          SET
            lease_owner = ${workerId},
            lease_token = ${leaseToken},
            lease_expires_at = statement_timestamp() + make_interval(secs => ${leaseSeconds}),
            attempt_count = r.attempt_count + 1,
            updated_at = statement_timestamp()
          FROM candidate
          WHERE r.id = candidate.id
          RETURNING
            r.id,
            r.baseline_version_id,
            r.source_reference,
            r.settings,
            r.status,
            r.deadline_at,
            r.created_at,
            r.poll_attempts,
            r.attempt_count,
            r.lease_token,
            r.scenario_attempt_id,
            r.document_request_id,
            r.generated_artifact_id,
            (r.deadline_at <= statement_timestamp()) AS deadline_exceeded
        `);
        const row = claimed.rows[0];
        if (!row) return null;

        const goldenResult = await tx.execute(sql`
          SELECT a.storage_key, a.sha256, a.size_bytes
          FROM intellidocqe.baseline_versions bv
          JOIN intellidocqe.artifacts a ON a.id = bv.artifact_id
          WHERE bv.id = ${String(row['baseline_version_id'])}
          LIMIT 1
        `);
        const golden = goldenResult.rows[0];
        if (!golden) {
          throw new Error('Pinned baseline artifact not found');
        }

        let generatedArtifact: StoredArtifact | null = null;
        if (row['generated_artifact_id'] !== null) {
          const genResult = await tx.execute(sql`
            SELECT storage_key, sha256, size_bytes
            FROM intellidocqe.artifacts
            WHERE id = ${String(row['generated_artifact_id'])}
            LIMIT 1
          `);
          const gen = genResult.rows[0];
          if (!gen) {
            throw new Error('Generated artifact metadata not found');
          }
          generatedArtifact = {
            storageKey: String(gen['storage_key']),
            sha256: String(gen['sha256']),
            sizeBytes: BigInt(String(gen['size_bytes'])),
          };
        }

        const documentRequestId =
          row['document_request_id'] === null
            ? null
            : String(row['document_request_id']);
        let documentRequestMode: 'fetch-only' | 'trigger-and-fetch' | null =
          null;
        let documentRequestStatus:
          | 'pending'
          | 'submitted'
          | 'ready'
          | 'failed'
          | 'timed_out'
          | null = null;
        let documentType: string | null = null;
        let correlationId: string | null = null;
        let payloadArtifact: StoredArtifact | null = null;

        if (documentRequestId) {
          const drResult = await tx.execute(sql`
            SELECT
              dr.mode,
              dr.status,
              dr.document_type,
              dr.correlation_id,
              pa.storage_key AS payload_storage_key,
              pa.sha256 AS payload_sha256,
              pa.size_bytes AS payload_size_bytes
            FROM intellidocqe.document_requests dr
            LEFT JOIN intellidocqe.artifacts pa ON pa.id = dr.payload_artifact_id
            WHERE dr.id = ${documentRequestId}
            LIMIT 1
          `);
          const dr = drResult.rows[0];
          if (dr) {
            documentRequestMode = String(dr['mode']) as
              | 'fetch-only'
              | 'trigger-and-fetch';
            documentRequestStatus = String(dr['status']) as
              | 'pending'
              | 'submitted'
              | 'ready'
              | 'failed'
              | 'timed_out';
            documentType = String(dr['document_type']);
            correlationId =
              dr['correlation_id'] === null
                ? null
                : String(dr['correlation_id']);
            if (dr['payload_storage_key'] !== null) {
              payloadArtifact = {
                storageKey: String(dr['payload_storage_key']),
                sha256: String(dr['payload_sha256']),
                sizeBytes: BigInt(String(dr['payload_size_bytes'])),
              };
            }
          }
        }

        const result: ClaimedComparisonRun = {
          id: String(row['id']),
          baselineVersionId: String(row['baseline_version_id']),
          sourceReference: String(row['source_reference']),
          settings: row['settings'] as JsonObject,
          status: String(row['status']) as RunStatus,
          deadlineAt: new Date(String(row['deadline_at'])),
          createdAt: new Date(String(row['created_at'])),
          pollAttempts: Number(row['poll_attempts']),
          attemptCount: Number(row['attempt_count']),
          leaseToken: String(row['lease_token']),
          scenarioAttemptId:
            row['scenario_attempt_id'] === null
              ? null
              : String(row['scenario_attempt_id']),
          documentRequestId,
          documentRequestMode,
          documentRequestStatus,
          documentType,
          correlationId,
          payloadArtifact,
          generatedArtifact,
          goldenArtifact: {
            storageKey: String(golden['storage_key']),
            sha256: String(golden['sha256']),
            sizeBytes: BigInt(String(golden['size_bytes'])),
          },
          deadlineExceeded: Boolean(row['deadline_exceeded']),
        };
        return result;
      });
    },

    async renewLease({ id, leaseToken, leaseSeconds }) {
      const updated = await db.execute(sql`
        UPDATE intellidocqe.comparison_runs
        SET
          lease_expires_at = statement_timestamp() + make_interval(secs => ${leaseSeconds}),
          updated_at = statement_timestamp()
        WHERE id = ${id}
          AND lease_token = ${leaseToken}
          AND status IN ('queued', 'waiting', 'running')
        RETURNING id
      `);
      return Boolean(updated.rows[0]);
    },

    async releaseLease({ id, leaseToken }) {
      await db.execute(sql`
        UPDATE intellidocqe.comparison_runs
        SET
          lease_owner = NULL,
          lease_token = NULL,
          lease_expires_at = NULL,
          updated_at = statement_timestamp()
        WHERE id = ${id}
          AND lease_token = ${leaseToken}
          AND status IN ('queued', 'waiting', 'running')
      `);
    },

    async markDocumentSubmitted({ id, leaseToken, status, correlationId }) {
      return db.transaction(async (tx) => {
        const locked = await tx.execute(sql`
          SELECT id, scenario_attempt_id, document_request_id, source_reference
          FROM intellidocqe.comparison_runs
          WHERE id = ${id}
            AND lease_token = ${leaseToken}
            AND status IN ('queued', 'waiting', 'running')
          FOR UPDATE
        `);
        const row = locked.rows[0];
        if (!row) return { outcome: 'stale_lease' };
        const documentRequestId =
          row['document_request_id'] === null
            ? null
            : String(row['document_request_id']);
        const attemptId =
          row['scenario_attempt_id'] === null
            ? null
            : String(row['scenario_attempt_id']);
        if (documentRequestId) {
          await appendDocumentAttempt(
            tx,
            documentRequestId,
            'submit',
            'success',
            null,
          );
          await advanceDocumentRequestIfOpen(tx, documentRequestId, status);
        }
        await appendAttemptEvent(
          tx,
          attemptId,
          `worker:${id}:document.submitted`,
          'document.submitted',
          {
            sourceReference: String(row['source_reference']),
            status,
            ...(correlationId ? { correlationId } : {}),
          },
        );
        return { outcome: 'updated' };
      });
    },

    async markWaitingOrTimeout({
      id,
      leaseToken,
      backoffMs,
      errorCode,
      recordDocumentAttempt,
      eventType,
      eventKey,
    }) {
      return db.transaction(async (tx) => {
        const locked = await tx.execute(sql`
          SELECT
            id,
            scenario_attempt_id,
            document_request_id,
            source_reference,
            (
              statement_timestamp() >= deadline_at
              OR (statement_timestamp() + (${backoffMs} * interval '1 millisecond')) >= deadline_at
            ) AS should_timeout
          FROM intellidocqe.comparison_runs
          WHERE id = ${id}
            AND lease_token = ${leaseToken}
            AND status IN ('queued', 'waiting', 'running')
          FOR UPDATE
        `);
        const row = locked.rows[0];
        if (!row) return { outcome: 'stale_lease', nextPollAt: null };

        const attemptId =
          row['scenario_attempt_id'] === null
            ? null
            : String(row['scenario_attempt_id']);
        const documentRequestId =
          row['document_request_id'] === null
            ? null
            : String(row['document_request_id']);

        if (row['should_timeout']) {
          const failureCode = errorCode ?? 'DOCUMENT_TIMEOUT';
          await tx.execute(sql`
            UPDATE intellidocqe.comparison_runs
            SET
              status = 'timed_out',
              next_poll_at = NULL,
              finished_at = GREATEST(created_at, statement_timestamp()),
              failure_code = ${failureCode},
              last_error_code = ${failureCode},
              lease_owner = NULL,
              lease_token = NULL,
              lease_expires_at = NULL,
              updated_at = statement_timestamp()
            WHERE id = ${id}
              AND lease_token = ${leaseToken}
          `);
          if (documentRequestId) {
            await appendDocumentAttempt(
              tx,
              documentRequestId,
              recordDocumentAttempt?.operation ?? 'poll',
              'error',
              failureCode,
            );
            await advanceDocumentRequestIfOpen(
              tx,
              documentRequestId,
              'timed_out',
            );
          }
          await appendAttemptEvent(
            tx,
            attemptId,
            `worker:${id}:comparison.timed_out`,
            'comparison.timed_out',
            {
              failureCode,
              sourceReference: String(row['source_reference']),
            },
          );
          return { outcome: 'timed_out', nextPollAt: null };
        }

        const updated = await tx.execute(sql`
          UPDATE intellidocqe.comparison_runs
          SET
            status = 'waiting',
            next_poll_at = GREATEST(
              created_at,
              LEAST(deadline_at, statement_timestamp() + (${backoffMs} * interval '1 millisecond'))
            ),
            poll_attempts = poll_attempts + 1,
            attempt_count = 0,
            last_error_code = ${errorCode ?? null},
            lease_owner = NULL,
            lease_token = NULL,
            lease_expires_at = NULL,
            updated_at = statement_timestamp()
          WHERE id = ${id}
            AND lease_token = ${leaseToken}
          RETURNING next_poll_at, poll_attempts
        `);
        const nextRow = updated.rows[0];
        if (documentRequestId && recordDocumentAttempt) {
          await appendDocumentAttempt(
            tx,
            documentRequestId,
            recordDocumentAttempt.operation,
            recordDocumentAttempt.status,
            recordDocumentAttempt.errorCode ?? null,
          );
        }
        if (eventType && eventKey) {
          await appendAttemptEvent(tx, attemptId, eventKey, eventType, {
            sourceReference: String(row['source_reference']),
            pollAttempts: Number(nextRow?.['poll_attempts'] ?? 0),
            ...(errorCode ? { errorCode } : {}),
          });
        }
        return {
          outcome: 'updated',
          nextPollAt: nextRow
            ? new Date(String(nextRow['next_poll_at']))
            : null,
        };
      });
    },

    async markRunning({ id, leaseToken, artifactId, artifact }) {
      return db.transaction(async (tx) => {
        const locked = await tx.execute(sql`
          SELECT id, scenario_attempt_id, generated_artifact_id, document_request_id, source_reference
          FROM intellidocqe.comparison_runs
          WHERE id = ${id}
            AND lease_token = ${leaseToken}
            AND status IN ('queued', 'waiting', 'running')
          FOR UPDATE
        `);
        const row = locked.rows[0];
        if (!row) return { outcome: 'stale_lease' };

        const attemptId =
          row['scenario_attempt_id'] === null
            ? null
            : String(row['scenario_attempt_id']);
        const storedArtifactId = await ensureArtifact(tx, artifactId, artifact);
        const firstRetrieval = row['generated_artifact_id'] === null;
        if (firstRetrieval) {
          await tx.execute(sql`
            UPDATE intellidocqe.comparison_runs
            SET
              status = 'running',
              next_poll_at = NULL,
              generated_artifact_id = ${storedArtifactId},
              last_error_code = NULL,
              updated_at = statement_timestamp()
            WHERE id = ${id}
              AND lease_token = ${leaseToken}
          `);
        } else {
          await tx.execute(sql`
            UPDATE intellidocqe.comparison_runs
            SET
              status = 'running',
              next_poll_at = NULL,
              last_error_code = NULL,
              updated_at = statement_timestamp()
            WHERE id = ${id}
              AND lease_token = ${leaseToken}
          `);
        }
        const documentRequestId =
          row['document_request_id'] === null
            ? null
            : String(row['document_request_id']);
        if (documentRequestId) {
          await appendDocumentAttempt(
            tx,
            documentRequestId,
            'retrieve',
            'success',
            null,
          );
          await advanceDocumentRequestIfOpen(tx, documentRequestId, 'ready');
        }
        if (firstRetrieval) {
          await appendAttemptEvent(
            tx,
            attemptId,
            `worker:${id}:document.retrieved`,
            'document.retrieved',
            {
              sourceReference: String(row['source_reference']),
              sizeBytes: String(artifact.sizeBytes),
            },
          );
        }
        await appendAttemptEvent(
          tx,
          attemptId,
          `worker:${id}:comparison.started`,
          'comparison.started',
          {
            comparisonRunId: id,
            sourceReference: String(row['source_reference']),
          },
        );
        return { outcome: 'updated' };
      });
    },

    async completeRun({
      id,
      leaseToken,
      verdict,
      summary,
      reportArtifactId,
      reportArtifact,
      findings,
      newId,
    }) {
      return db.transaction(async (tx) => {
        const locked = await tx.execute(sql`
          SELECT id, scenario_attempt_id, generated_artifact_id, source_reference
          FROM intellidocqe.comparison_runs
          WHERE id = ${id}
            AND lease_token = ${leaseToken}
            AND status = 'running'
          FOR UPDATE
        `);
        const row = locked.rows[0];
        if (!row || row['generated_artifact_id'] === null) {
          return { outcome: 'stale_lease' };
        }
        const attemptId =
          row['scenario_attempt_id'] === null
            ? null
            : String(row['scenario_attempt_id']);
        const generatedArtifactId = String(row['generated_artifact_id']);
        const storedReportId = await ensureArtifact(
          tx,
          reportArtifactId,
          reportArtifact,
        );

        for (const finding of findings) {
          await tx.execute(sql`
            INSERT INTO intellidocqe.comparison_findings (
              id, comparison_run_id, sequence_no, page_no, category, severity, summary, details
            ) VALUES (
              ${newId()},
              ${id},
              ${finding.sequenceNo},
              ${finding.pageNo},
              ${finding.category},
              ${finding.severity},
              ${finding.summary},
              ${finding.details === null ? null : sql`${JSON.stringify(finding.details)}::jsonb`}
            )
            ON CONFLICT (comparison_run_id, sequence_no) DO NOTHING
          `);
        }

        await tx.execute(sql`
          INSERT INTO intellidocqe.evidence_links (id, artifact_id, comparison_run_id, kind)
          VALUES (${newId()}, ${generatedArtifactId}, ${id}, 'pdf')
          ON CONFLICT DO NOTHING
        `);
        await tx.execute(sql`
          INSERT INTO intellidocqe.evidence_links (id, artifact_id, comparison_run_id, kind)
          VALUES (${newId()}, ${storedReportId}, ${id}, 'report')
          ON CONFLICT DO NOTHING
        `);

        await tx.execute(sql`
          UPDATE intellidocqe.comparison_runs
          SET
            status = 'completed',
            verdict = ${verdict},
            report_artifact_id = ${storedReportId},
            summary = ${JSON.stringify(summary)}::jsonb,
            next_poll_at = NULL,
            finished_at = GREATEST(created_at, statement_timestamp()),
            last_error_code = NULL,
            lease_owner = NULL,
            lease_token = NULL,
            lease_expires_at = NULL,
            updated_at = statement_timestamp()
          WHERE id = ${id}
            AND lease_token = ${leaseToken}
        `);
        await appendAttemptEvent(
          tx,
          attemptId,
          `worker:${id}:comparison.completed`,
          'comparison.completed',
          {
            comparisonRunId: id,
            sourceReference: String(row['source_reference']),
            verdict,
            findingCount: findings.length,
          },
        );
        return { outcome: 'updated' };
      });
    },

    async markFailed({ id, leaseToken, failureCode, recordDocumentAttempt }) {
      return db.transaction(async (tx) => {
        const updated = await tx.execute(sql`
          UPDATE intellidocqe.comparison_runs
          SET
            status = 'failed',
            next_poll_at = NULL,
            finished_at = GREATEST(created_at, statement_timestamp()),
            failure_code = ${failureCode},
            last_error_code = ${failureCode},
            lease_owner = NULL,
            lease_token = NULL,
            lease_expires_at = NULL,
            updated_at = statement_timestamp()
          WHERE id = ${id}
            AND lease_token = ${leaseToken}
            AND status IN ('queued', 'waiting', 'running')
          RETURNING scenario_attempt_id, document_request_id, source_reference
        `);
        const row = updated.rows[0];
        if (!row) return { outcome: 'stale_lease' };
        const attemptId =
          row['scenario_attempt_id'] === null
            ? null
            : String(row['scenario_attempt_id']);
        const documentRequestId =
          row['document_request_id'] === null
            ? null
            : String(row['document_request_id']);
        if (documentRequestId && recordDocumentAttempt) {
          await appendDocumentAttempt(
            tx,
            documentRequestId,
            recordDocumentAttempt.operation,
            'error',
            recordDocumentAttempt.errorCode,
          );
          await advanceDocumentRequestIfOpen(tx, documentRequestId, 'failed');
        }
        await appendAttemptEvent(
          tx,
          attemptId,
          `worker:${id}:comparison.failed`,
          'comparison.failed',
          {
            comparisonRunId: id,
            sourceReference: String(row['source_reference']),
            failureCode,
          },
        );
        return { outcome: 'updated' };
      });
    },

    async markTimedOut({ id, leaseToken, failureCode }) {
      return db.transaction(async (tx) => {
        const locked = await tx.execute(sql`
          SELECT scenario_attempt_id, document_request_id, generated_artifact_id, source_reference
          FROM intellidocqe.comparison_runs
          WHERE id = ${id}
            AND lease_token = ${leaseToken}
            AND status IN ('queued', 'waiting', 'running')
          FOR UPDATE
        `);
        const row = locked.rows[0];
        if (!row) return { outcome: 'stale_lease' };
        const attemptId =
          row['scenario_attempt_id'] === null
            ? null
            : String(row['scenario_attempt_id']);
        await tx.execute(sql`
          UPDATE intellidocqe.comparison_runs
          SET
            status = 'timed_out',
            next_poll_at = NULL,
            finished_at = GREATEST(created_at, statement_timestamp()),
            failure_code = ${failureCode},
            last_error_code = ${failureCode},
            lease_owner = NULL,
            lease_token = NULL,
            lease_expires_at = NULL,
            updated_at = statement_timestamp()
          WHERE id = ${id}
            AND lease_token = ${leaseToken}
        `);
        const documentRequestId =
          row['document_request_id'] === null
            ? null
            : String(row['document_request_id']);
        if (documentRequestId && row['generated_artifact_id'] === null) {
          await appendDocumentAttempt(
            tx,
            documentRequestId,
            'poll',
            'error',
            failureCode,
          );
          await advanceDocumentRequestIfOpen(
            tx,
            documentRequestId,
            'timed_out',
          );
        }
        await appendAttemptEvent(
          tx,
          attemptId,
          `worker:${id}:comparison.timed_out`,
          'comparison.timed_out',
          {
            comparisonRunId: id,
            sourceReference: String(row['source_reference']),
            failureCode,
          },
        );
        return { outcome: 'updated' };
      });
    },
  };
}

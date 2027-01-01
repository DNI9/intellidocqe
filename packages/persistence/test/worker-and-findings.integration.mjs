import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { sql } from 'drizzle-orm';
import { createDocumentAcquisitionService } from '@intellidocqe/application';
import { createLocalArtifactStorage } from '@intellidocqe/artifact-storage';
import { processClaimedRun } from '@intellidocqe/jobs';
import { createDeterministicPdfComparator } from '@intellidocqe/pdf-engine';
import { createLocalFolderSource } from '@intellidocqe/source-connectors';
import {
  createComparisonJobStore,
  createMvpStore,
  createRepositories,
  createRunStore,
  openDatabase,
  readDatabaseUrl,
} from '../dist/index.js';

function escapePdfText(text) {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');
}

function buildPdf(text) {
  const ops = `BT /F1 12 Tf 72 720 Td (${escapePdfText(text)}) Tj ET\n`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
    `<< /Length ${Buffer.byteLength(ops, 'utf8')} >>\nstream\n${ops}endstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = [0];
  objs.forEach((b, i) => {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += `${i + 1} 0 obj\n${b}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'utf8');
}

test('Phase 5+6 PostgreSQL worker leases, stale recovery, linked document sync, PDF comparison and findings', async () => {
  const { database, close } = openDatabase(
    readDatabaseUrl(process.env.DATABASE_URL),
  );
  const sourceDir = await mkdtemp(join(tmpdir(), 'iqe-src-'));
  const artifactDir = await mkdtemp(join(tmpdir(), 'iqe-art-'));

  const repos = createRepositories(database);
  const runStore = createRunStore(database);
  const mvpStore = createMvpStore(database);
  const jobStore = createComparisonJobStore(database);
  const storage = createLocalArtifactStorage(artifactDir);
  const documents = createDocumentAcquisitionService(
    createLocalFolderSource(sourceDir, 10 * 1024 * 1024),
  );
  const comparator = createDeterministicPdfComparator();
  const silentLogger = { info() {}, warn() {}, error() {} };

  const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
  const projectId = randomUUID();
  const nodeTypeId = randomUUID();
  const nodeId = randomUUID();
  const testCaseId = randomUUID();
  const batchId = randomUUID();
  const scenarioRunId = randomUUID();
  const attemptId = randomUUID();
  const docReqId = randomUUID();
  const baselineId = randomUUID();
  const baselineVersionId = randomUUID();
  const runMatchId = randomUUID();
  const runMismatchId = randomUUID();
  const runStaleId = randomUUID();
  const matchArtifactIds = [];

  try {
    const goldenBytes = buildPdf('Policy Approved 100');
    const mismatchBytes = buildPdf('Policy Approved 200');
    const goldenStored = await storage.putPdf(goldenBytes);

    await repos.artifacts.register({
      id: randomUUID(),
      ...goldenStored,
    });
    await repos.baselines.create({ id: baselineId, name: `Golden-${suffix}` });
    const goldenArtifactId = String(
      (
        await database.execute(
          sql`SELECT id FROM intellidocqe.artifacts WHERE storage_key=${goldenStored.storageKey}`,
        )
      ).rows[0].id,
    );
    matchArtifactIds.push(goldenArtifactId);
    await repos.baselines.addApprovedVersion({
      id: baselineVersionId,
      baselineId,
      version: 1,
      artifactId: goldenArtifactId,
    });

    // Linked Phase 1-3 fixture for document_requests sync.
    await mvpStore.create('projects', projectId, {
      project_key: `WK_${suffix}`,
      name: 'Worker Test',
    });
    await mvpStore.create('project_node_types', nodeTypeId, {
      project_id: projectId,
      type_key: 'lob',
      label: 'LOB',
      depth: 1,
    });
    await mvpStore.create('project_nodes', nodeId, {
      project_id: projectId,
      parent_id: null,
      node_type_id: nodeTypeId,
      node_key: 'PNC',
      name: 'P&C',
    });
    await mvpStore.create('test_cases', testCaseId, {
      project_id: projectId,
      node_id: nodeId,
      case_key: `TC-${suffix}`,
      name: 'Worker TC',
    });
    await mvpStore.create('execution_batches', batchId, {
      project_id: projectId,
      external_run_id: `batch-${suffix}`,
      framework: 'cucumber',
      environment: 'qa',
    });
    await mvpStore.create('scenario_runs', scenarioRunId, {
      project_id: projectId,
      batch_id: batchId,
      test_case_id: testCaseId,
      external_execution_id: `sr-${suffix}`,
    });
    await mvpStore.create('scenario_attempts', attemptId, {
      scenario_run_id: scenarioRunId,
      attempt_number: 1,
    });
    await mvpStore.create('document_requests', docReqId, {
      attempt_id: attemptId,
      request_key: `req-${suffix}`,
      document_type: 'schedule',
      source_type: 'local',
      source_reference: `match-${suffix}`,
      mode: 'fetch-only',
      deadline_at: new Date(Date.now() + 300_000).toISOString(),
    });

    const mkRunInput = (id, ref, links = {}) => ({
      id,
      baselineVersionId,
      sourceType: 'local',
      sourceReference: ref,
      settings: { ignoreWhitespace: false },
      deadlineAt: new Date(Date.now() + 300_000),
      idempotencyKey: null,
      requestHash: null,
      scenarioAttemptId: null,
      documentRequestId: null,
      ...links,
    });

    await runStore.create(
      mkRunInput(runMatchId, `match-${suffix}`, {
        scenarioAttemptId: attemptId,
        documentRequestId: docReqId,
      }),
    );
    await runStore.create(mkRunInput(runMismatchId, `mismatch-${suffix}`));
    await runStore.create(mkRunInput(runStaleId, `stale-${suffix}`));

    // Two concurrent workers claim distinct runs via SKIP LOCKED.
    const [claim1, claim2] = await Promise.all([
      jobStore.claimNext({ workerId: 'w1', leaseSeconds: 60 }),
      jobStore.claimNext({ workerId: 'w2', leaseSeconds: 60 }),
    ]);
    assert.ok(claim1 && claim2);
    assert.notEqual(claim1.id, claim2.id);

    // Worker 1 releases lease; stale token fails to update after Worker 2 re-claims.
    const oldToken = claim1.leaseToken;
    await jobStore.releaseLease({ id: claim1.id, leaseToken: oldToken });
    const expiredCheck = await jobStore.markFailed({
      id: claim1.id,
      leaseToken: oldToken,
      failureCode: 'SHOULD_NOT_APPLY',
    });
    assert.equal(expiredCheck.outcome, 'stale_lease');

    // Release claim2 too so we can drive match/mismatch deterministically by sourceReference.
    await jobStore.releaseLease({
      id: claim2.id,
      leaseToken: claim2.leaseToken,
    });

    // Claim the linked match run while PDF is still missing -> waiting + document_request_attempt logged.
    const claimedWaiting = await jobStore.claimNext({
      workerId: 'w1',
      leaseSeconds: 60,
    });
    assert.equal(claimedWaiting?.id, runMatchId);
    const deps = {
      jobStore,
      documents,
      storage,
      comparator,
      logger: silentLogger,
      newId: randomUUID,
      leaseSeconds: 60,
      pollIntervalMs: 100,
      maxPollBackoffMs: 1000,
      maxCrashAttempts: 5,
    };
    assert.equal(await processClaimedRun(claimedWaiting, deps), 'waiting');

    // Force next_poll_at due and publish matching PDF atomically.
    await database.execute(
      sql`UPDATE intellidocqe.comparison_runs SET next_poll_at = GREATEST(created_at, statement_timestamp() - interval '1 second') WHERE id = ${runMatchId}`,
    );
    await writeFile(join(sourceDir, `match-${suffix}.pdf.tmp`), goldenBytes);
    await rename(
      join(sourceDir, `match-${suffix}.pdf.tmp`),
      join(sourceDir, `match-${suffix}.pdf`),
    );

    const claimedMatch = await jobStore.claimNext({
      workerId: 'w1',
      leaseSeconds: 60,
    });
    assert.equal(claimedMatch?.id, runMatchId);
    assert.equal(await processClaimedRun(claimedMatch, deps), 'completed');

    const matchRow = await runStore.get(runMatchId);
    assert.equal(matchRow?.status, 'completed');
    assert.equal(matchRow?.verdict, 'match');
    assert.ok(matchRow?.generatedArtifactId && matchRow?.reportArtifactId);
    assert.equal(matchRow?.leaseToken, null);
    matchArtifactIds.push(
      matchRow.generatedArtifactId,
      matchRow.reportArtifactId,
    );

    // Linked document request should now be 'ready' with poll + retrieve attempts recorded.
    const docReqRow = await mvpStore.get('document_requests', docReqId);
    assert.equal(docReqRow?.status, 'ready');
    const docAttempts = await database.execute(
      sql`SELECT operation, status, attempt_number FROM intellidocqe.document_request_attempts WHERE document_request_id=${docReqId} ORDER BY attempt_number`,
    );
    assert.equal(docAttempts.rows.length, 2);

    // Publish mismatching PDF and complete runMismatchId -> completed with verdict='mismatch' and immutable finding.
    await writeFile(
      join(sourceDir, `mismatch-${suffix}.pdf.tmp`),
      mismatchBytes,
    );
    await rename(
      join(sourceDir, `mismatch-${suffix}.pdf.tmp`),
      join(sourceDir, `mismatch-${suffix}.pdf`),
    );
    const claimedMismatch = await jobStore.claimNext({
      workerId: 'w2',
      leaseSeconds: 60,
    });
    assert.equal(claimedMismatch?.id, runMismatchId);
    assert.equal(await processClaimedRun(claimedMismatch, deps), 'completed');

    const mismatchRow = await runStore.get(runMismatchId);
    assert.equal(mismatchRow?.status, 'completed');
    assert.equal(mismatchRow?.verdict, 'mismatch');
    if (mismatchRow?.generatedArtifactId) {
      matchArtifactIds.push(mismatchRow.generatedArtifactId);
    }
    if (mismatchRow?.reportArtifactId) {
      matchArtifactIds.push(mismatchRow.reportArtifactId);
    }

    const findings = await database.execute(
      sql`SELECT id, category, page_no, severity FROM intellidocqe.comparison_findings WHERE comparison_run_id=${runMismatchId}`,
    );
    assert.equal(findings.rows.length, 1);
    assert.equal(findings.rows[0].category, 'text_mismatch');

    // Findings are immutable.
    await assert.rejects(
      database.execute(
        sql`UPDATE intellidocqe.comparison_findings SET summary='tampered' WHERE id=${String(findings.rows[0].id)}`,
      ),
      (error) => (error.cause ?? error).code === '23514',
    );

    // Report evidence link exists and verifies against LocalArtifactStorage SHA-256.
    const evRows = await database.execute(
      sql`SELECT kind, a.storage_key, a.sha256, a.size_bytes FROM intellidocqe.evidence_links e JOIN intellidocqe.artifacts a ON a.id=e.artifact_id WHERE e.comparison_run_id=${runMismatchId} ORDER BY kind`,
    );
    assert.deepEqual(
      evRows.rows.map((r) => r.kind),
      ['pdf', 'report'],
    );
    const reportRow = evRows.rows.find((r) => r.kind === 'report');
    const reportBytes = await storage.read({
      storageKey: String(reportRow.storage_key),
      sha256: String(reportRow.sha256),
      sizeBytes: BigInt(String(reportRow.size_bytes)),
    });
    assert.equal(
      JSON.parse(Buffer.from(reportBytes).toString()).verdict,
      'mismatch',
    );

    // Stale-lease recovery after expiry on runStaleId.
    const staleClaim = await jobStore.claimNext({
      workerId: 'w-crashed',
      leaseSeconds: 60,
    });
    assert.equal(staleClaim?.id, runStaleId);
    await database.execute(
      sql`UPDATE intellidocqe.comparison_runs SET lease_expires_at = statement_timestamp() - interval '1 second' WHERE id=${runStaleId}`,
    );
    const recoveredClaim = await jobStore.claimNext({
      workerId: 'w-recovery',
      leaseSeconds: 60,
    });
    assert.equal(recoveredClaim?.id, runStaleId);
    assert.notEqual(recoveredClaim?.leaseToken, staleClaim.leaseToken);
    assert.equal(
      (
        await jobStore.markTimedOut({
          id: runStaleId,
          leaseToken: staleClaim.leaseToken,
          failureCode: 'STALE',
        })
      ).outcome,
      'stale_lease',
    );
    assert.equal(
      (
        await jobStore.markTimedOut({
          id: runStaleId,
          leaseToken: recoveredClaim.leaseToken,
          failureCode: 'DOCUMENT_TIMEOUT',
        })
      ).outcome,
      'updated',
    );
  } finally {
    try {
      await database.execute(
        sql`DELETE FROM intellidocqe.comparison_findings WHERE comparison_run_id IN (${runMatchId}, ${runMismatchId}, ${runStaleId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.evidence_links WHERE comparison_run_id IN (${runMatchId}, ${runMismatchId}, ${runStaleId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.comparison_runs WHERE id IN (${runMatchId}, ${runMismatchId}, ${runStaleId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.document_request_attempts WHERE document_request_id = ${docReqId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.document_requests WHERE id = ${docReqId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.execution_events WHERE attempt_id = ${attemptId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.scenario_attempts WHERE id = ${attemptId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.scenario_runs WHERE id = ${scenarioRunId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.execution_batches WHERE id = ${batchId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.test_cases WHERE id = ${testCaseId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.project_nodes WHERE id = ${nodeId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.project_node_types WHERE id = ${nodeTypeId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.projects WHERE id = ${projectId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.baseline_versions WHERE id = ${baselineVersionId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.baselines WHERE id = ${baselineId}`,
      );
      const uniqueArtifactIds = [...new Set(matchArtifactIds)];
      if (uniqueArtifactIds.length > 0) {
        await database.execute(
          sql`DELETE FROM intellidocqe.artifacts WHERE id IN (${sql.join(
            uniqueArtifactIds.map((id) => sql`${id}`),
            sql`, `,
          )})`,
        );
      }
    } finally {
      await close();
      await rm(sourceDir, { recursive: true, force: true });
      await rm(artifactDir, { recursive: true, force: true });
    }
  }
});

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
  createReportingStore,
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

test('Phase 7+8 non-blocking completion, post-attempt events, hierarchy rollups, history filters, and findings pagination', async () => {
  const { database, close } = openDatabase(
    readDatabaseUrl(process.env.DATABASE_URL),
  );
  const sourceDir = await mkdtemp(join(tmpdir(), 'iqe-p78-src-'));
  const artifactDir = await mkdtemp(join(tmpdir(), 'iqe-p78-art-'));

  const repos = createRepositories(database);
  const runStore = createRunStore(database);
  const mvpStore = createMvpStore(database);
  const jobStore = createComparisonJobStore(database);
  const reportingStore = createReportingStore(database);
  const storage = createLocalArtifactStorage(artifactDir);
  const documents = createDocumentAcquisitionService(
    createLocalFolderSource(sourceDir, 10 * 1024 * 1024),
  );
  const comparator = createDeterministicPdfComparator();
  const silentLogger = { info() {}, warn() {}, error() {} };

  const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
  const projectId = randomUUID();
  const lobTypeId = randomUUID();
  const stateTypeId = randomUUID();
  const rootNodeId = randomUUID();
  const childNodeId = randomUUID();
  const caseAId = randomUUID();
  const caseBId = randomUUID();
  const batchQaId = randomUUID();
  const batchUatId = randomUUID();
  const runAId = randomUUID();
  const runBId = randomUUID();
  const attemptAId = randomUUID();
  const attemptBId = randomUUID();
  const stepAId = randomUUID();
  const stepBlockedId = randomUUID();
  const eventPreId = randomUUID();
  const eventPostId = randomUUID();
  const docReqAId = randomUUID();
  const baselineId = randomUUID();
  const baselineVersionId = randomUUID();
  const cmpMismatchId = randomUUID();
  const attemptEvidenceId = randomUUID();
  const trackedArtifactIds = [];

  try {
    // Seed golden PDF baseline.
    const goldenStored = await storage.putPdf(buildPdf('Contract Total 100'));
    const goldenArtifactId = randomUUID();
    await repos.artifacts.register({ id: goldenArtifactId, ...goldenStored });
    trackedArtifactIds.push(goldenArtifactId);
    await repos.baselines.create({ id: baselineId, name: `P78-${suffix}` });
    await repos.baselines.addApprovedVersion({
      id: baselineVersionId,
      baselineId,
      version: 1,
      artifactId: goldenArtifactId,
    });

    // Build nested hierarchy: project -> rootNode (LOB) -> childNode (State).
    await mvpStore.create('projects', projectId, {
      project_key: `P78_${suffix}`,
      name: 'Phase 7+8 Project',
    });
    await mvpStore.create('project_node_types', lobTypeId, {
      project_id: projectId,
      type_key: 'lob',
      label: 'Line of Business',
      depth: 1,
    });
    await mvpStore.create('project_node_types', stateTypeId, {
      project_id: projectId,
      type_key: 'state',
      label: 'State',
      depth: 2,
    });
    await mvpStore.create('project_nodes', rootNodeId, {
      project_id: projectId,
      parent_id: null,
      node_type_id: lobTypeId,
      node_key: 'auto',
      name: 'Auto',
    });
    await mvpStore.create('project_nodes', childNodeId, {
      project_id: projectId,
      parent_id: rootNodeId,
      node_type_id: stateTypeId,
      node_key: 'ca',
      name: 'California',
    });
    await mvpStore.create('test_cases', caseAId, {
      project_id: projectId,
      node_id: childNodeId,
      case_key: `TC_A_${suffix}`,
      name: 'Policy Issuance PDF',
    });
    await mvpStore.create('test_cases', caseBId, {
      project_id: projectId,
      node_id: rootNodeId,
      case_key: `TC_B_${suffix}`,
      name: 'Renewal Summary',
    });

    // Two batches across qa and uat. Batch QA stays 'running' throughout.
    await mvpStore.create('execution_batches', batchQaId, {
      project_id: projectId,
      external_run_id: `qa-${suffix}`,
      framework: 'generic-http',
      environment: 'qa',
    });
    await mvpStore.create('execution_batches', batchUatId, {
      project_id: projectId,
      external_run_id: `uat-${suffix}`,
      framework: 'generic-http',
      environment: 'uat',
    });

    await mvpStore.create('scenario_runs', runAId, {
      project_id: projectId,
      batch_id: batchQaId,
      test_case_id: caseAId,
      external_execution_id: `exec-a-${suffix}`,
      tags: ['@smoke', '@pdf'],
    });
    await mvpStore.create('scenario_runs', runBId, {
      project_id: projectId,
      batch_id: batchUatId,
      test_case_id: caseBId,
      external_execution_id: `exec-b-${suffix}`,
      tags: ['@uat'],
    });

    await mvpStore.create('scenario_attempts', attemptAId, {
      scenario_run_id: runAId,
      attempt_number: 1,
    });
    await mvpStore.create('scenario_attempts', attemptBId, {
      scenario_run_id: runBId,
      attempt_number: 1,
    });

    // Record step, pre-finish event, document request, and linked queued comparison.
    await mvpStore.create('step_results', stepAId, {
      attempt_id: attemptAId,
      sequence_no: 1,
      name: 'Trigger policy document generation',
      status: 'passed',
      duration_ms: 150,
    });
    await mvpStore.create('execution_events', eventPreId, {
      attempt_id: attemptAId,
      event_key: `evt-pre-${suffix}`,
      event_type: 'document.requested',
      safe_metadata: { source: 'local' },
    });

    const docRef = `doc_p78_${suffix}`;
    await mvpStore.create('document_requests', docReqAId, {
      attempt_id: attemptAId,
      request_key: `req-${suffix}`,
      document_type: 'policy',
      source_type: 'local',
      source_reference: docRef,
      mode: 'fetch-only',
      deadline_at: new Date(Date.now() + 60_000).toISOString(),
    });

    const createdCmp = await runStore.create({
      id: cmpMismatchId,
      baselineVersionId,
      sourceType: 'local',
      sourceReference: docRef,
      settings: { ignoreWhitespace: false },
      deadlineAt: new Date(Date.now() + 60_000),
      idempotencyKey: `p78-key-${suffix}`,
      requestHash: 'a'.repeat(64),
      scenarioAttemptId: attemptAId,
      documentRequestId: docReqAId,
    });
    assert.equal(createdCmp.run.status, 'queued');

    // Attach attempt-level report evidence.
    const logBytes = Buffer.from('{"step":"queued"}', 'utf8');
    const logStored = await storage.put('report', logBytes);
    const logArtifactId = randomUUID();
    const evResult = await mvpStore.registerArtifactAndEvidence({
      artifactId: logArtifactId,
      evidenceId: attemptEvidenceId,
      attemptId: attemptAId,
      kind: 'report',
      ...logStored,
    });
    if (evResult.link.artifact_id) {
      trackedArtifactIds.push(String(evResult.link.artifact_id));
    }

    // Non-blocking: mark attempt A 'passed' immediately while batch is 'running' and comparison is 'queued'.
    const finishRes = await mvpStore.finishAttempt(attemptAId, 'passed', 500);
    assert.equal(finishRes.outcome, 'updated');

    // Post-attempt execution_events MUST succeed (Approved Option 1).
    const postEventRes = await mvpStore.createOrReuse(
      'execution_events',
      eventPostId,
      {
        attempt_id: attemptAId,
        event_key: `evt-post-${suffix}`,
        event_type: 'comparison.queued',
        safe_metadata: { comparisonRunId: cmpMismatchId },
      },
    );
    assert.equal(postEventRes.reused, false);

    // Post-attempt step_results MUST still be rejected with 409_STATE via createOrReuse.
    await assert.rejects(
      () =>
        mvpStore.createOrReuse('step_results', stepBlockedId, {
          attempt_id: attemptAId,
          sequence_no: 2,
          name: 'Should fail after terminal attempt',
          status: 'passed',
        }),
      (err) => {
        let cur = err;
        for (let i = 0; i < 5 && cur; i += 1) {
          if (cur.code === '409_STATE') return true;
          cur = cur.cause;
        }
        return false;
      },
    );

    // Truthful live in-flight dashboard state: passed + queued, matchRate = null.
    const inflightSummary = await reportingStore.getProjectSummary(projectId);
    assert.ok(inflightSummary);
    assert.equal(inflightSummary.automation.passed, 1);
    assert.equal(inflightSummary.automation.running, 1);
    assert.equal(inflightSummary.comparison.queued, 1);
    assert.equal(inflightSummary.comparison.matchRate, null);

    const inflightDetail = await reportingStore.getAttemptDetail(attemptAId);
    assert.ok(inflightDetail);
    assert.equal(inflightDetail.automationStatus, 'passed');
    assert.equal(inflightDetail.batch.status, 'running');
    assert.equal(inflightDetail.comparisons[0].comparisonStatus, 'queued');
    assert.equal(inflightDetail.comparisons[0].comparisonVerdict, null);
    assert.equal(inflightDetail.nodePath.length, 2);
    assert.equal(inflightDetail.nodePath[0].nodeKey, 'auto');
    assert.equal(inflightDetail.nodePath[1].nodeKey, 'ca');

    // Now drop a mismatching PDF and execute the worker claim + compare.
    const tmpPdf = join(sourceDir, `${docRef}.tmp`);
    const finalPdf = join(sourceDir, `${docRef}.pdf`);
    await writeFile(tmpPdf, buildPdf('Contract Total 250'));
    await rename(tmpPdf, finalPdf);

    const claimed = await jobStore.claimNext({
      workerId: `worker-${suffix}`,
      leaseSeconds: 60,
    });
    assert.ok(claimed);
    assert.equal(claimed.id, cmpMismatchId);
    const outcome = await processClaimedRun(claimed, {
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
    });
    assert.equal(outcome, 'completed');

    // After worker finishes: attempt stays 'passed', batch stays 'running', comparison is 'completed (mismatch)'.
    const finalDetail = await reportingStore.getAttemptDetail(attemptAId);
    assert.ok(finalDetail);
    assert.equal(finalDetail.automationStatus, 'passed');
    assert.equal(finalDetail.batch.status, 'running');
    assert.equal(finalDetail.comparisons[0].comparisonStatus, 'completed');
    assert.equal(finalDetail.comparisons[0].comparisonVerdict, 'mismatch');
    assert.ok(finalDetail.comparisons[0].findingsCount >= 1);
    assert.ok(
      finalDetail.evidence.some(
        (e) => e.downloadUrl === `/api/v1/reports/evidence/${e.id}/download`,
      ),
    );

    // Track worker-created artifacts for scoped cleanup.
    const cmpDetail = await reportingStore.getComparisonDetail(cmpMismatchId, {
      pageNo: 1,
      severity: 'error',
      limit: 1,
      offset: 0,
    });
    assert.ok(cmpDetail);
    assert.equal(cmpDetail.comparisonStatus, 'completed');
    assert.equal(cmpDetail.comparisonVerdict, 'mismatch');
    assert.ok(cmpDetail.findingsTotal >= 1);
    assert.equal(cmpDetail.findings.length, 1);
    if (cmpDetail.generatedArtifactId) {
      trackedArtifactIds.push(cmpDetail.generatedArtifactId);
    }
    if (cmpDetail.reportArtifactId) {
      trackedArtifactIds.push(cmpDetail.reportArtifactId);
    }

    // Verify hierarchy rollup and matchRate = 0 (0 match / 1 completed).
    const finalSummary = await reportingStore.getProjectSummary(projectId);
    assert.ok(finalSummary);
    assert.equal(finalSummary.comparison.completed, 1);
    assert.equal(finalSummary.comparison.mismatch, 1);
    assert.equal(finalSummary.comparison.matchRate, 0);
    const rootSummary = finalSummary.nodes.find((n) => n.id === rootNodeId);
    assert.ok(rootSummary);
    assert.equal(rootSummary.testCaseCount, 2); // caseB direct + caseA descendant
    assert.equal(rootSummary.comparison.mismatch, 1);
    assert.equal(rootSummary.children[0].id, childNodeId);
    assert.equal(rootSummary.children[0].comparison.mismatch, 1);

    // Environment filter narrows to QA only.
    const qaSummary = await reportingStore.getProjectSummary(projectId, {
      environment: 'qa',
    });
    assert.ok(qaSummary);
    assert.equal(qaSummary.automation.totalAttempts, 1);
    assert.equal(qaSummary.automation.passed, 1);

    // Subtree nodeId filter + verdict filter + cursor pagination in listHistory.
    const subtreeHistory = await reportingStore.listHistory(projectId, {
      nodeId: rootNodeId,
      limit: 1,
    });
    assert.equal(subtreeHistory.items.length, 1);
    assert.ok(subtreeHistory.nextCursor);
    const [b64Time, b64Id] = JSON.parse(
      Buffer.from(subtreeHistory.nextCursor, 'base64url').toString(),
    );
    const page2 = await reportingStore.listHistory(projectId, {
      nodeId: rootNodeId,
      limit: 10,
      cursor: { time: new Date(b64Time), id: b64Id },
    });
    assert.equal(page2.items.length, 1);
    assert.notEqual(
      page2.items[0].attemptId,
      subtreeHistory.items[0].attemptId,
    );

    const mismatchOnly = await reportingStore.listHistory(projectId, {
      verdict: 'mismatch',
      limit: 10,
    });
    assert.equal(mismatchOnly.items.length, 1);
    assert.equal(mismatchOnly.items[0].attemptId, attemptAId);
    assert.equal(mismatchOnly.items[0].automationStatus, 'passed');

    // Date-range filtering (from/to) on summary, history, and events.
    const windowStart = new Date(Date.now() - 60_000);
    const windowEnd = new Date(Date.now() + 60_000);
    const futureStart = new Date(Date.now() + 86_400_000);
    const inWindowSummary = await reportingStore.getProjectSummary(projectId, {
      from: windowStart,
      to: windowEnd,
    });
    assert.equal(inWindowSummary?.automation.totalAttempts, 2);
    const futureSummary = await reportingStore.getProjectSummary(projectId, {
      from: futureStart,
    });
    assert.equal(futureSummary?.automation.totalAttempts, 0);
    const inWindowHistory = await reportingStore.listHistory(projectId, {
      from: windowStart,
      to: windowEnd,
      limit: 10,
    });
    assert.equal(inWindowHistory.items.length, 2);
    const futureHistory = await reportingStore.listHistory(projectId, {
      from: futureStart,
      limit: 10,
    });
    assert.equal(futureHistory.items.length, 0);

    // Searchable execution_events with eventType/date filters and cursor paging.
    const allEvents = await reportingStore.listAttemptEvents(attemptAId, {
      from: windowStart,
      to: windowEnd,
      limit: 1,
    });
    assert.ok(allEvents);
    assert.equal(allEvents.items.length, 1);
    assert.ok(allEvents.nextCursor);
    const [evTime, evId] = JSON.parse(
      Buffer.from(allEvents.nextCursor, 'base64url').toString(),
    );
    const evPage2 = await reportingStore.listAttemptEvents(attemptAId, {
      limit: 10,
      cursor: { time: new Date(evTime), id: evId },
    });
    const futureEvents = await reportingStore.listAttemptEvents(attemptAId, {
      from: futureStart,
      limit: 10,
    });
    assert.equal(futureEvents?.items.length, 0);
    assert.ok(evPage2);
    const page2Types = new Set(evPage2.items.map((e) => e.eventType));
    assert.ok(
      evPage2.items.length >= 1,
      'Expected remaining events on page 2 including worker lifecycle events',
    );
    assert.ok(
      page2Types.has('comparison.queued') ||
        allEvents.items[0].eventType === 'comparison.queued',
    );

    const filteredEvents = await reportingStore.listAttemptEvents(attemptAId, {
      eventType: 'comparison.queued',
      limit: 10,
    });
    assert.ok(filteredEvents);
    assert.equal(filteredEvents.items.length, 1);
    assert.equal(filteredEvents.items[0].eventType, 'comparison.queued');
  } finally {
    try {
      // Collect any extra artifact IDs attached via evidence_links before deleting.
      const extraArtRes = await database.execute(sql`
        SELECT artifact_id FROM intellidocqe.evidence_links
        WHERE attempt_id IN (${attemptAId}, ${attemptBId})
           OR comparison_run_id = ${cmpMismatchId}
           OR document_request_id = ${docReqAId}
      `);
      for (const row of extraArtRes.rows) {
        if (row.artifact_id) trackedArtifactIds.push(String(row.artifact_id));
      }

      // Disable immutable triggers only inside this disposable test cleanup isn't allowed;
      // delete only rows permitted by triggers, leaving nothing un-scoped.
      await database.execute(
        sql`DELETE FROM intellidocqe.comparison_findings WHERE comparison_run_id = ${cmpMismatchId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.evidence_links WHERE attempt_id IN (${attemptAId}, ${attemptBId}) OR comparison_run_id = ${cmpMismatchId} OR document_request_id = ${docReqAId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.comparison_runs WHERE id = ${cmpMismatchId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.document_request_attempts WHERE document_request_id = ${docReqAId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.document_requests WHERE id = ${docReqAId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.step_results WHERE attempt_id IN (${attemptAId}, ${attemptBId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.execution_events WHERE attempt_id IN (${attemptAId}, ${attemptBId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.scenario_attempts WHERE id IN (${attemptAId}, ${attemptBId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.scenario_runs WHERE id IN (${runAId}, ${runBId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.execution_batches WHERE id IN (${batchQaId}, ${batchUatId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.test_cases WHERE id IN (${caseAId}, ${caseBId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.project_nodes WHERE id IN (${childNodeId}, ${rootNodeId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.project_node_types WHERE id IN (${stateTypeId}, ${lobTypeId})`,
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
      const uniqueIds = [...new Set(trackedArtifactIds)];
      if (uniqueIds.length > 0) {
        await database.execute(
          sql`DELETE FROM intellidocqe.artifacts WHERE id IN (${sql.join(
            uniqueIds.map((id) => sql`${id}`),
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

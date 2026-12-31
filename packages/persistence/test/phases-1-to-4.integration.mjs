import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { sql } from 'drizzle-orm';
import {
  createMvpStore,
  createRepositories,
  createRunStore,
  openDatabase,
  readDatabaseUrl,
} from '../dist/index.js';

function pgCode(error) {
  let current = error;
  for (let i = 0; i < 5; i += 1) {
    if (!current || typeof current !== 'object') return undefined;
    if (typeof current.code === 'string') return current.code;
    current = current.cause;
  }
  return undefined;
}

async function expectCode(promise, expectedCode) {
  await assert.rejects(promise, (error) => pgCode(error) === expectedCode);
}

test('Phase 1-4 end-to-end PostgreSQL invariants, concurrency, links and evidence', async () => {
  const { database, close } = openDatabase(
    readDatabaseUrl(process.env.DATABASE_URL),
  );
  const store = createMvpStore(database);
  const repos = createRepositories(database);
  const runStore = createRunStore(database);

  const p1 = randomUUID();
  const p2 = randomUUID();
  const suffix = randomUUID().replaceAll('-', '').slice(0, 12);
  const t1Lob = randomUUID();
  const t1Txn = randomUUID();
  const t1Feat = randomUUID();
  const t2Lob = randomUUID();
  const n1Lob = randomUUID();
  const n1Txn = randomUUID();
  const n1Feat = randomUUID();
  const n2Lob = randomUUID();
  const tc1 = randomUUID();
  const b1 = randomUUID();
  const ds1 = randomUUID();
  const ds2 = randomUUID();
  const dv1 = randomUUID();
  const dv2 = randomUUID();
  const batch1 = randomUUID();
  const sr1 = randomUUID();
  const sr2 = randomUUID();
  const att1 = randomUUID();
  const att2 = randomUUID();
  const dr1 = randomUUID();
  const dr2 = randomUUID();
  const goldenArtifactId = randomUUID();
  const baselineId = randomUUID();
  const baselineVersionId = randomUUID();
  const reportArtifactId = randomUUID();
  const run1Id = randomUUID();
  const run2Id = randomUUID();
  const legacyRunId = randomUUID();
  const ev2 = randomUUID();
  const ev3 = randomUUID();

  try {
    // ── Phase 1: Project hierarchy, cycles, cross-project isolation, archival & tag resolution ──
    await store.create('projects', p1, {
      project_key: `P1_${suffix}`,
      name: 'Insurance P1',
    });
    await store.create('projects', p2, {
      project_key: `P2_${suffix}`,
      name: 'Insurance P2',
    });

    await store.create('project_node_types', t1Lob, {
      project_id: p1,
      type_key: 'lob',
      label: 'LOB',
      depth: 1,
    });
    await store.create('project_node_types', t1Txn, {
      project_id: p1,
      type_key: 'txn',
      label: 'Transaction',
      depth: 2,
    });
    await store.create('project_node_types', t1Feat, {
      project_id: p1,
      type_key: 'feature',
      label: 'Feature',
      depth: 3,
    });
    await store.create('project_node_types', t2Lob, {
      project_id: p2,
      type_key: 'lob',
      label: 'LOB',
      depth: 1,
    });

    await store.create('project_nodes', n1Lob, {
      project_id: p1,
      parent_id: null,
      node_type_id: t1Lob,
      node_key: 'PNC',
      name: 'P&C',
    });
    await store.create('project_nodes', n2Lob, {
      project_id: p2,
      parent_id: null,
      node_type_id: t2Lob,
      node_key: 'LIFE',
      name: 'Life',
    });

    // Duplicate root key rejected.
    await expectCode(
      store.create('project_nodes', randomUUID(), {
        project_id: p1,
        parent_id: null,
        node_type_id: t1Lob,
        node_key: 'PNC',
        name: 'Dup Root',
      }),
      '23505',
    );

    // Wrong depth root rejected.
    await expectCode(
      store.create('project_nodes', randomUUID(), {
        project_id: p1,
        parent_id: null,
        node_type_id: t1Txn,
        node_key: 'BADROOT',
        name: 'Bad Root',
      }),
      '23514',
    );

    // Cross-project node_type rejected.
    await expectCode(
      store.create('project_nodes', randomUUID(), {
        project_id: p1,
        parent_id: null,
        node_type_id: t2Lob,
        node_key: 'CROSS',
        name: 'Cross',
      }),
      '23514',
    );

    await store.create('project_nodes', n1Txn, {
      project_id: p1,
      parent_id: n1Lob,
      node_type_id: t1Txn,
      node_key: 'NB',
      name: 'New Business',
    });
    await store.create('project_nodes', n1Feat, {
      project_id: p1,
      parent_id: n1Txn,
      node_type_id: t1Feat,
      node_key: 'SCHED',
      name: 'Policy Schedule',
    });

    // Duplicate sibling key rejected.
    await expectCode(
      store.create('project_nodes', randomUUID(), {
        project_id: p1,
        parent_id: n1Lob,
        node_type_id: t1Txn,
        node_key: 'NB',
        name: 'Dup Sibling',
      }),
      '23505',
    );

    // Cross-project parent rejected (BEFORE trigger raises 23514 prior to composite FK check).
    await expectCode(
      store.create('project_nodes', randomUUID(), {
        project_id: p1,
        parent_id: n2Lob,
        node_type_id: t1Txn,
        node_key: 'XPARENT',
        name: 'Cross Parent',
      }),
      '23514',
    );

    // Changing node_type_id of a node with children rejected.
    await expectCode(
      database.execute(
        sql`UPDATE intellidocqe.project_nodes SET node_type_id=${t1Feat} WHERE id=${n1Txn}`,
      ),
      '23514',
    );

    // Cycle rejected (n1Lob -> parent n1Feat).
    await expectCode(
      database.execute(
        sql`UPDATE intellidocqe.project_nodes SET parent_id=${n1Feat}, node_type_id=${t1Feat} WHERE id=${n1Lob}`,
      ),
      '23514',
    );

    await store.create('test_cases', tc1, {
      project_id: p1,
      node_id: n1Feat,
      case_key: `PNC-NB-${suffix}`,
      name: 'Generate schedule PDF',
    });

    // Cross-project test case node rejected.
    await expectCode(
      store.create('test_cases', randomUUID(), {
        project_id: p1,
        node_id: n2Lob,
        case_key: `BAD-${suffix}`,
        name: 'Bad Cross TC',
      }),
      '23503',
    );

    const tag = `@qe_case_${suffix}`;
    await store.create('automation_bindings', b1, {
      test_case_id: tc1,
      framework: 'cucumber',
      repository: `repo-${suffix}`,
      scenario_key: 'nb/schedule.feature:12',
      tag,
    });

    // Project tree and tag resolution.
    const tree = await store.getProjectTree(p1);
    assert.equal(tree?.length, 1);
    assert.equal(tree[0].children[0].children[0].nodeKey, 'SCHED');
    assert.equal(await store.getProjectTree(randomUUID()), null);

    const resolved = await store.resolveTag({
      framework: 'cucumber',
      repository: `repo-${suffix}`,
      tag,
    });
    assert.equal(resolved?.testCase.id, tc1);
    assert.deepEqual(
      resolved?.nodePath.map((n) => n.nodeKey),
      ['PNC', 'NB', 'SCHED'],
    );

    // Archive hides node from default tree and tag resolution, still visible when includeArchived=true.
    await store.archive('project_nodes', n1Txn);
    assert.equal((await store.getProjectTree(p1))[0].children.length, 0);
    assert.equal(
      (await store.getProjectTree(p1, { includeArchived: true }))[0].children
        .length,
      1,
    );
    assert.equal(
      await store.resolveTag({
        framework: 'cucumber',
        repository: `repo-${suffix}`,
        tag,
      }),
      null,
    );
    assert.equal(
      (
        await store.resolveTag({
          framework: 'cucumber',
          repository: `repo-${suffix}`,
          tag,
          includeArchived: true,
        })
      )?.testCase.id,
      tc1,
    );
    // Unarchive fixture? No, archival is tested; subsequent phases don't require unarchived node.

    // ── Phase 2: Execution history, immutable test data, Scenario Outline, retries, steps & paging ──
    await store.create('test_data_sets', ds1, {
      project_id: p1,
      data_key: `DATA_${suffix}`,
      name: 'Schedule data',
    });
    await store.create('test_data_sets', ds2, {
      project_id: p2,
      data_key: `DATA2_${suffix}`,
      name: 'Other project data',
    });
    await store.create('test_data_versions', dv1, {
      data_set_id: ds1,
      version: 1,
      payload_sha256: '1'.repeat(64),
      schema_version: 'v1',
    });
    await store.create('test_data_versions', dv2, {
      data_set_id: ds2,
      version: 1,
      payload_sha256: '2'.repeat(64),
      schema_version: 'v1',
    });

    // Test data versions are immutable.
    await expectCode(
      database.execute(
        sql`UPDATE intellidocqe.test_data_versions SET schema_version='v2' WHERE id=${dv1}`,
      ),
      '23514',
    );

    const batchPayload = {
      project_id: p1,
      external_run_id: `ci-${suffix}`,
      framework: 'cucumber',
      environment: 'qa',
      git_commit: 'abc123',
      ci_id: 'gh-run-42',
    };
    const batchCreated = await store.createOrReuse(
      'execution_batches',
      batch1,
      batchPayload,
    );
    assert.equal(batchCreated.reused, false);
    // Omitting optional field that was previously set MUST be detected as conflict!
    const withoutCi = { ...batchPayload };
    delete withoutCi.ci_id;
    await expectCode(
      store.createOrReuse('execution_batches', randomUUID(), withoutCi),
      '23505',
    );

    // Parallel Scenario Outline example rows with JSONB tags.
    const [r1, r2] = await Promise.all([
      store.createOrReuse('scenario_runs', sr1, {
        project_id: p1,
        batch_id: batch1,
        test_case_id: tc1,
        example_key: 'row-1',
        external_execution_id: `exec-1-${suffix}`,
        tags: [tag, '@smoke'],
      }),
      store.createOrReuse('scenario_runs', sr2, {
        project_id: p1,
        batch_id: batch1,
        test_case_id: tc1,
        example_key: 'row-2',
        external_execution_id: `exec-2-${suffix}`,
        tags: [tag, '@regression'],
      }),
    ]);
    assert.equal(r1.reused, false);
    assert.equal(r2.reused, false);
    assert.deepEqual(r1.row.tags, [tag, '@smoke']);

    // scenario_runs immutable.
    await expectCode(
      database.execute(
        sql`UPDATE intellidocqe.scenario_runs SET example_key='mutated' WHERE id=${sr1}`,
      ),
      '23514',
    );

    // Cross-project test data version rejected.
    await expectCode(
      store.createOrReuse('scenario_attempts', randomUUID(), {
        scenario_run_id: sr1,
        attempt_number: 1,
        data_version_id: dv2,
      }),
      '23514',
    );

    // Retries as separate attempts.
    await store.createOrReuse('scenario_attempts', att1, {
      scenario_run_id: sr1,
      attempt_number: 1,
      data_version_id: dv1,
    });
    await store.createOrReuse('scenario_attempts', att2, {
      scenario_run_id: sr1,
      attempt_number: 2,
      data_version_id: dv1,
    });

    // Step result & execution event idempotency.
    const stepPayload = {
      attempt_id: att1,
      sequence_no: 0,
      name: 'Given policy exists',
      status: 'passed',
      duration_ms: 120,
    };
    const step1 = await store.createOrReuse(
      'step_results',
      randomUUID(),
      stepPayload,
    );
    const stepReplay = await store.createOrReuse(
      'step_results',
      randomUUID(),
      stepPayload,
    );
    assert.equal(step1.reused, false);
    assert.equal(stepReplay.reused, true);
    assert.equal(stepReplay.row.id, step1.row.id);
    await expectCode(
      store.createOrReuse('step_results', randomUUID(), {
        ...stepPayload,
        status: 'failed',
      }),
      '23505',
    );

    const eventPayload = {
      attempt_id: att1,
      event_key: 'evt-1',
      event_type: 'doc_requested',
      safe_metadata: { docType: 'schedule' },
    };
    const evFirst = await store.createOrReuse(
      'execution_events',
      randomUUID(),
      eventPayload,
    );
    const evReplay = await store.createOrReuse(
      'execution_events',
      randomUUID(),
      eventPayload,
    );
    assert.equal(evFirst.reused, false);
    assert.equal(evReplay.reused, true);
    await expectCode(
      store.createOrReuse('execution_events', randomUUID(), {
        attempt_id: att1,
        event_key: 'evt-1',
        event_type: 'doc_requested',
      }),
      '23505',
    );

    // Finish attempt -> updated, second finish -> conflict, missing -> not_found.
    assert.equal(
      (await store.finishAttempt(att1, 'failed', 500)).outcome,
      'updated',
    );
    assert.equal(
      (await store.finishAttempt(att1, 'passed')).outcome,
      'conflict',
    );
    assert.equal(
      (await store.finishAttempt(randomUUID(), 'passed')).outcome,
      'not_found',
    );

    // Identical replay still allowed on terminal attempt, new step/event rejected with 409_STATE.
    assert.equal(
      (await store.createOrReuse('step_results', randomUUID(), stepPayload))
        .reused,
      true,
    );
    await expectCode(
      store.createOrReuse('step_results', randomUUID(), {
        attempt_id: att1,
        sequence_no: 1,
        name: 'Late step',
        status: 'passed',
      }),
      '409_STATE',
    );

    // Finish batch -> conflict & immutability.
    assert.equal(
      (await store.finishBatch(batch1, 'passed')).outcome,
      'updated',
    );
    assert.equal(
      (await store.finishBatch(batch1, 'failed')).outcome,
      'conflict',
    );
    await expectCode(
      database.execute(
        sql`UPDATE intellidocqe.execution_batches SET environment='prod' WHERE id=${batch1}`,
      ),
      '23514',
    );

    // Cursor pagination over scenario_runs in batch1.
    const page1 = await store.listPage('scenario_runs', {
      batchId: batch1,
      limit: 1,
    });
    assert.equal(page1.items.length, 1);
    assert.ok(page1.nextCursor);
    const [t, cid] = JSON.parse(
      Buffer.from(page1.nextCursor, 'base64url').toString(),
    );
    const page2 = await store.listPage('scenario_runs', {
      batchId: batch1,
      limit: 1,
      cursor: { time: new Date(t), id: cid },
    });
    assert.equal(page2.items.length, 1);
    assert.equal(page2.nextCursor, null);
    assert.notEqual(page1.items[0].id, page2.items[0].id);

    // ── Phase 3: Multiple document requests per attempt, transitions, and linked comparison runs ──
    const deadline = new Date(Date.now() + 600_000).toISOString();
    const dr1Payload = {
      attempt_id: att2,
      request_key: 'schedule-pdf',
      document_type: 'schedule',
      source_type: 'local',
      source_reference: `sched-${suffix}`,
      mode: 'fetch-only',
      payload_hash: '3'.repeat(64),
      correlation_id: `corr-${suffix}`,
      deadline_at: deadline,
    };
    const drResults = await Promise.all(
      Array.from({ length: 4 }, () =>
        store.createOrReuse('document_requests', dr1, dr1Payload),
      ),
    );
    assert.equal(new Set(drResults.map((x) => x.row.id)).size, 1);
    assert.equal(drResults.filter((x) => !x.reused).length, 1);
    // Omitting correlation_id on replay must conflict.
    const drWithoutCorr = { ...dr1Payload };
    delete drWithoutCorr.correlation_id;
    await expectCode(
      store.createOrReuse('document_requests', randomUUID(), drWithoutCorr),
      '23505',
    );

    await store.createOrReuse('document_requests', dr2, {
      attempt_id: att2,
      request_key: 'notice-pdf',
      document_type: 'notice',
      source_type: 'local',
      source_reference: `notice-${suffix}`,
      mode: 'fetch-only',
      deadline_at: deadline,
    });

    // document_request_attempts idempotent replay.
    const draPayload = {
      document_request_id: dr1,
      attempt_number: 1,
      operation: 'poll',
      status: 'pending',
    };
    assert.equal(
      (
        await store.createOrReuse(
          'document_request_attempts',
          randomUUID(),
          draPayload,
        )
      ).reused,
      false,
    );
    assert.equal(
      (
        await store.createOrReuse(
          'document_request_attempts',
          randomUUID(),
          draPayload,
        )
      ).reused,
      true,
    );

    // Valid transition pending -> submitted -> ready; ready -> failed conflict.
    assert.equal(
      (await store.transitionDocumentRequest(dr1, 'submitted')).outcome,
      'updated',
    );
    assert.equal(
      (await store.transitionDocumentRequest(dr1, 'ready')).outcome,
      'updated',
    );
    assert.equal(
      (await store.transitionDocumentRequest(dr1, 'failed')).outcome,
      'conflict',
    );

    // Approved baseline fixture.
    await repos.artifacts.register({
      id: goldenArtifactId,
      storageKey: `aa/${'a'.repeat(64)}.pdf`,
      sha256: 'a'.repeat(64),
      sizeBytes: 100n,
    });
    await repos.baselines.create({
      id: baselineId,
      name: `Golden ${suffix}`,
    });
    await repos.baselines.addApprovedVersion({
      id: baselineVersionId,
      baselineId,
      version: 1,
      artifactId: goldenArtifactId,
    });

    const baseRun = (id, overrides = {}) => ({
      id,
      baselineVersionId,
      sourceType: 'local',
      sourceReference: `doc-${suffix}`,
      settings: { ignoreWhitespace: false },
      deadlineAt: new Date(Date.now() + 300_000),
      idempotencyKey: null,
      requestHash: null,
      scenarioAttemptId: null,
      documentRequestId: null,
      ...overrides,
    });

    // Legacy standalone comparison run still works with null links.
    const legacy = await runStore.create(baseRun(legacyRunId));
    assert.equal(legacy.run.scenarioAttemptId, null);
    assert.equal(legacy.run.documentRequestId, null);

    // Reject documentRequestId without scenarioAttemptId.
    await assert.rejects(
      runStore.create(baseRun(randomUUID(), { documentRequestId: dr1 })),
      (error) => error.code === 'INVALID_LINK',
    );

    // Reject mismatched scenarioAttemptId / documentRequestId.
    await assert.rejects(
      runStore.create(
        baseRun(randomUUID(), {
          scenarioAttemptId: att1,
          documentRequestId: dr1,
        }),
      ),
      (error) => error.code === 'INVALID_LINK',
    );

    // Two separate comparison runs linked to two document requests under the same attempt.
    const linked1 = await runStore.create(
      baseRun(run1Id, { scenarioAttemptId: att2, documentRequestId: dr1 }),
    );
    const linked2 = await runStore.create(
      baseRun(run2Id, { scenarioAttemptId: att2, documentRequestId: dr2 }),
    );
    assert.equal(linked1.run.documentRequestId, dr1);
    assert.equal(linked2.run.documentRequestId, dr2);

    // ── Phase 4: Evidence single owner, immutability, multi-owner & idempotent registration ──
    const pdfHash = 'b'.repeat(64);
    const pdfKey = `bb/${pdfHash}.pdf`;
    const reportHash = 'c'.repeat(64);
    const reportKey = `cc/${reportHash}.json`;

    const concurrentEv = await Promise.all(
      Array.from({ length: 4 }, () =>
        store.registerArtifactAndEvidence({
          artifactId: randomUUID(),
          storageKey: pdfKey,
          sha256: pdfHash,
          sizeBytes: 256n,
          evidenceId: randomUUID(),
          attemptId: att2,
          kind: 'pdf',
        }),
      ),
    );
    const winningEv1Id = concurrentEv[0].link.id;
    assert.equal(new Set(concurrentEv.map((x) => x.link.id)).size, 1);
    assert.equal(concurrentEv.filter((x) => !x.reused).length, 1);
    const winningArtifactId = concurrentEv[0].link.artifact_id;

    // Register against documentRequestId and comparisonRunId owners.
    await store.registerArtifactAndEvidence({
      artifactId: winningArtifactId,
      storageKey: pdfKey,
      sha256: pdfHash,
      sizeBytes: 256n,
      evidenceId: ev2,
      documentRequestId: dr1,
      kind: 'pdf',
    });
    await store.registerArtifactAndEvidence({
      artifactId: reportArtifactId,
      storageKey: reportKey,
      sha256: reportHash,
      sizeBytes: 64n,
      evidenceId: ev3,
      comparisonRunId: run1Id,
      kind: 'report',
    });

    // Metadata conflict rejected.
    await assert.rejects(
      store.registerArtifactAndEvidence({
        artifactId: randomUUID(),
        storageKey: pdfKey,
        sha256: pdfHash,
        sizeBytes: 999n,
        evidenceId: randomUUID(),
        attemptId: att1,
        kind: 'pdf',
      }),
      /metadata conflict/i,
    );

    // Single-owner check rejects 0 or 2 owners.
    await expectCode(
      database.execute(
        sql`INSERT INTO intellidocqe.evidence_links (id, artifact_id, kind) VALUES (${randomUUID()}, ${winningArtifactId}, 'pdf')`,
      ),
      '23514',
    );
    await expectCode(
      database.execute(
        sql`INSERT INTO intellidocqe.evidence_links (id, artifact_id, attempt_id, document_request_id, kind) VALUES (${randomUUID()}, ${winningArtifactId}, ${att2}, ${dr1}, 'pdf')`,
      ),
      '23514',
    );

    // evidence_links immutable.
    await expectCode(
      database.execute(
        sql`UPDATE intellidocqe.evidence_links SET kind='log' WHERE id=${winningEv1Id}`,
      ),
      '23514',
    );

    const downloaded = await store.getEvidenceArtifact(ev3);
    assert.equal(downloaded?.kind, 'report');
    assert.equal(downloaded?.storageKey, reportKey);
    assert.equal(await store.ownerExists({ comparisonRunId: run1Id }), true);
    assert.equal(await store.ownerExists({ attemptId: randomUUID() }), false);
    assert.equal(await store.hasArtifactByKey(reportKey), true);
    assert.ok((await store.listReferencedArtifactKeys()).has(pdfKey));
  } finally {
    try {
      await database.execute(
        sql`DELETE FROM intellidocqe.evidence_links WHERE attempt_id IN (${att1}, ${att2}) OR document_request_id IN (${dr1}, ${dr2}) OR comparison_run_id IN (${run1Id}, ${run2Id}, ${legacyRunId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.comparison_runs WHERE id IN (${run1Id}, ${run2Id}, ${legacyRunId})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.document_request_attempts WHERE document_request_id IN (${dr1}, ${dr2})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.document_requests WHERE id IN (${dr1}, ${dr2})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.execution_events WHERE attempt_id IN (${att1}, ${att2})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.step_results WHERE attempt_id IN (${att1}, ${att2})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.scenario_attempts WHERE id IN (${att1}, ${att2})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.scenario_runs WHERE id IN (${sr1}, ${sr2})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.execution_batches WHERE id = ${batch1}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.baseline_versions WHERE id = ${baselineVersionId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.baselines WHERE id = ${baselineId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.artifacts WHERE storage_key IN (${`aa/${'a'.repeat(64)}.pdf`}, ${`bb/${'b'.repeat(64)}.pdf`}, ${`cc/${'c'.repeat(64)}.json`})`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.automation_bindings WHERE id = ${b1}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.test_cases WHERE id = ${tc1}`,
      );
    } finally {
      await close();
    }
  }
});

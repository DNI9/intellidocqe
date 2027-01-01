import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { sql } from 'drizzle-orm';
import { createTriggerService } from '@intellidocqe/application';
import { createLocalArtifactStorage } from '@intellidocqe/artifact-storage';
import {
  createBaselineStore,
  createComparisonJobStore,
  createReportingStore,
  createTriggerStore,
  openDatabase,
} from '../dist/index.js';

const databaseUrl = process.env.DATABASE_URL;

function buildSimplePdf(text) {
  const ops = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [4 0 R] /Count 1 >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>',
    `<< /Length ${Buffer.byteLength(ops, 'utf8')} >>\nstream\n${ops}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets = [0];
  objs.forEach((body, idx) => {
    offsets.push(Buffer.byteLength(out, 'utf8'));
    out += `${idx + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'utf8');
}

test(
  'TriggerStore resolves binding/projectKey, stores payload artifacts, handles idempotency and baseline ambiguity',
  { skip: !databaseUrl },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), 'intellidocqe-trig-'));
    const storage = createLocalArtifactStorage(dir);
    const { database, close } = openDatabase(databaseUrl);
    const baselineStore = createBaselineStore(database);
    const triggerStore = createTriggerStore(database);
    const jobStore = createComparisonJobStore(database);
    const reportingStore = createReportingStore(database);
    const triggerService = createTriggerService(triggerStore, {
      now: () => new Date(),
      newId: randomUUID,
      hash: (input) =>
        createHash('sha256')
          .update(
            JSON.stringify({
              testCaseId: input.testCaseId ?? null,
              binding: input.binding ?? null,
              documentType: input.documentType,
              payload: input.payload ?? null,
            }),
          )
          .digest('hex'),
      storage,
    });

    const projectId = randomUUID();
    const nodeTypeId = randomUUID();
    const nodeId = randomUUID();
    const testCaseId = randomUUID();
    const bindingId = randomUUID();
    const baseline1Id = randomUUID();
    const baseline2Id = randomUUID();
    const suffix = randomUUID().slice(0, 8);
    const projectKey = `TRIG_${suffix}`;
    const tag = `@trig_${suffix}`;
    const createdAttemptIds = [];
    const createdBatchIds = [];
    const createdRunIds = [];
    const createdDocReqIds = [];
    const createdArtifactIds = [];

    try {
      await database.execute(sql`
        INSERT INTO intellidocqe.projects (id, project_key, name)
        VALUES (${projectId}, ${projectKey}, 'Trigger Test')
      `);
      await database.execute(sql`
        INSERT INTO intellidocqe.project_node_types (id, project_id, type_key, label, depth)
        VALUES (${nodeTypeId}, ${projectId}, 'module', 'Module', 1)
      `);
      await database.execute(sql`
        INSERT INTO intellidocqe.project_nodes (id, project_id, node_type_id, node_key, name)
        VALUES (${nodeId}, ${projectId}, ${nodeTypeId}, 'billing', 'Billing')
      `);
      await database.execute(sql`
        INSERT INTO intellidocqe.test_cases (id, project_id, node_id, case_key, name)
        VALUES (${testCaseId}, ${projectId}, ${nodeId}, 'TC_TRIG', 'Trigger PDF case')
      `);
      await database.execute(sql`
        INSERT INTO intellidocqe.automation_bindings (id, test_case_id, framework, repository, scenario_key, tag)
        VALUES (${bindingId}, ${testCaseId}, 'cucumber-jvm', 'acme/repo', ${`sc_${suffix}`}, ${tag})
      `);

      const pdf = buildSimplePdf('Approved invoice');
      const storedPdf = await storage.putPdf(pdf);
      await baselineStore.createBaseline({
        id: baseline1Id,
        projectId,
        documentType: 'invoice',
        name: 'Primary invoice',
      });
      const v1 = await baselineStore.createVersionWithArtifact({
        baselineId: baseline1Id,
        versionId: randomUUID(),
        artifactId: randomUUID(),
        storageKey: storedPdf.storageKey,
        sha256: storedPdf.sha256,
        sizeBytes: storedPdf.sizeBytes,
      });
      assert.equal(v1.outcome, 'created');
      createdArtifactIds.push(v1.version.artifactId);

      // 1. Trigger via binding + payload artifact + Idempotency-Key
      const idemKey = `idem-${suffix}`;
      const first = await triggerService.trigger(
        {
          binding: {
            framework: 'cucumber-jvm',
            repository: 'acme/repo',
            tag,
          },
          environment: 'qa',
          automationStatus: 'passed',
          documentType: 'invoice',
          mode: 'trigger-and-fetch',
          ignoreWhitespace: false,
          timeoutSeconds: 60,
          payload: { orderId: 'ORD-100' },
          steps: [
            {
              sequenceNo: 1,
              name: 'Submit order',
              status: 'passed',
              durationMs: 120,
            },
          ],
        },
        idemKey,
      );
      createdAttemptIds.push(first.attemptId);
      createdBatchIds.push(first.batchId);
      createdRunIds.push(first.comparisonRunId);
      createdDocReqIds.push(first.documentRequestId);

      assert.equal(first.reused, false);
      assert.equal(first.projectId, projectId);
      assert.equal(first.baselineVersionId, v1.version.id);
      assert.equal(first.automationStatus, 'passed');
      assert.equal(first.batchStatus, 'passed');
      assert.equal(first.documentRequestStatus, 'pending');

      // 2. Idempotent replay returns same IDs
      const replay = await triggerService.trigger(
        {
          binding: {
            framework: 'cucumber-jvm',
            repository: 'acme/repo',
            tag,
          },
          environment: 'qa',
          automationStatus: 'passed',
          documentType: 'invoice',
          mode: 'trigger-and-fetch',
          ignoreWhitespace: false,
          timeoutSeconds: 60,
          payload: { orderId: 'ORD-100' },
          steps: [
            {
              sequenceNo: 1,
              name: 'Submit order',
              status: 'passed',
              durationMs: 120,
            },
          ],
        },
        idemKey,
      );
      assert.equal(replay.reused, true);
      assert.equal(replay.attemptId, first.attemptId);
      assert.equal(replay.comparisonRunId, first.comparisonRunId);

      // 3. Conflicting payload under same Idempotency-Key rejects with IDEMPOTENCY_CONFLICT
      await assert.rejects(
        () =>
          triggerService.trigger(
            {
              binding: {
                framework: 'cucumber-jvm',
                repository: 'acme/repo',
                tag,
              },
              environment: 'qa',
              automationStatus: 'passed',
              documentType: 'invoice',
              mode: 'trigger-and-fetch',
              ignoreWhitespace: false,
              timeoutSeconds: 60,
              payload: { orderId: 'ORD-999' },
            },
            idemKey,
          ),
        (err) => err?.code === 'IDEMPOTENCY_CONFLICT',
      );

      // 4. Worker claims job with stored payloadArtifact and transitions pending -> submitted
      const claimed = await jobStore.claimNext({
        workerId: 'worker-trig',
        leaseToken: randomUUID(),
        leaseSeconds: 60,
      });
      assert.ok(claimed);
      assert.equal(claimed.id, first.comparisonRunId);
      assert.equal(claimed.documentRequestMode, 'trigger-and-fetch');
      assert.equal(claimed.documentRequestStatus, 'pending');
      assert.ok(claimed.payloadArtifact);
      const storedPayload = JSON.parse(
        Buffer.from(await storage.read(claimed.payloadArtifact)).toString(
          'utf8',
        ),
      );
      assert.deepEqual(storedPayload, { orderId: 'ORD-100' });

      const submitted = await jobStore.markDocumentSubmitted({
        id: claimed.id,
        leaseToken: claimed.leaseToken,
        status: 'submitted',
        correlationId: 'ext-corr-1',
      });
      assert.equal(submitted.outcome, 'updated');

      const detail = await reportingStore.getAttemptDetail(first.attemptId);
      assert.ok(detail);
      assert.equal(detail.documentRequests[0].status, 'submitted');
      assert.ok((detail.documentAttempts?.length ?? 0) >= 1);
      assert.equal(detail.documentAttempts[0].operation, 'submit');

      const projEvents = await reportingStore.listProjectEvents(projectId, {
        limit: 10,
      });
      assert.ok(projEvents);
      const types = new Set(projEvents.items.map((e) => e.eventType));
      assert.ok(types.has('workflow.triggered'));
      assert.ok(types.has('document.submitted'));

      // 5. Second active baseline for same (projectId, documentType) causes BASELINE_AMBIGUOUS
      await baselineStore.createBaseline({
        id: baseline2Id,
        projectId,
        documentType: 'invoice',
        name: 'Duplicate invoice',
      });
      const v2 = await baselineStore.createVersionWithArtifact({
        baselineId: baseline2Id,
        versionId: randomUUID(),
        artifactId: randomUUID(),
        storageKey: storedPdf.storageKey,
        sha256: storedPdf.sha256,
        sizeBytes: storedPdf.sizeBytes,
      });
      assert.equal(v2.outcome, 'created');
      createdArtifactIds.push(v2.version.artifactId);

      await assert.rejects(
        () =>
          triggerService.trigger(
            {
              projectKey,
              caseKey: 'TC_TRIG',
              environment: 'qa',
              automationStatus: 'passed',
              documentType: 'invoice',
              mode: 'trigger-and-fetch',
              ignoreWhitespace: false,
              timeoutSeconds: 60,
            },
            null,
          ),
        (err) => err?.code === 'BASELINE_AMBIGUOUS',
      );

      // 6. Concurrent identical Idempotency-Key triggers resolve to one row (no 23505 crash)
      const raceKey = `race-${suffix}`;
      const raceInput = {
        binding: { framework: 'cucumber-jvm', repository: 'acme/repo', tag },
        environment: 'qa',
        automationStatus: 'running',
        closeBatch: true,
        baselineVersionId: v1.version.id,
        documentType: 'invoice',
        mode: 'trigger-and-fetch',
        ignoreWhitespace: false,
        timeoutSeconds: 60,
      };
      const [raceA, raceB] = await Promise.all([
        triggerService.trigger(raceInput, raceKey),
        triggerService.trigger(raceInput, raceKey),
      ]);
      createdAttemptIds.push(raceA.attemptId);
      createdBatchIds.push(raceA.batchId);
      createdRunIds.push(raceA.comparisonRunId);
      createdDocReqIds.push(raceA.documentRequestId);
      assert.equal(raceA.attemptId, raceB.attemptId);
      assert.equal(raceA.comparisonRunId, raceB.comparisonRunId);
      assert.equal([raceA.reused, raceB.reused].filter(Boolean).length, 1);
      // Batch must remain 'running' even though closeBatch: true because attempt is still running
      assert.equal(raceA.batchStatus, 'running');
      assert.equal(raceB.batchStatus, 'running');
    } finally {
      try {
        if (createdRunIds.length) {
          await database.execute(
            sql`DELETE FROM intellidocqe.comparison_runs WHERE id IN (${sql.join(
              createdRunIds.map((id) => sql`${id}`),
              sql`, `,
            )})`,
          );
        }
        if (createdDocReqIds.length) {
          const payloadRes = await database.execute(
            sql`SELECT payload_artifact_id FROM intellidocqe.document_requests WHERE id IN (${sql.join(
              createdDocReqIds.map((id) => sql`${id}`),
              sql`, `,
            )})`,
          );
          for (const row of payloadRes.rows) {
            if (row.payload_artifact_id) {
              createdArtifactIds.push(String(row.payload_artifact_id));
            }
          }
          await database.execute(
            sql`DELETE FROM intellidocqe.document_request_attempts WHERE document_request_id IN (${sql.join(
              createdDocReqIds.map((id) => sql`${id}`),
              sql`, `,
            )})`,
          );
          await database.execute(
            sql`DELETE FROM intellidocqe.document_requests WHERE id IN (${sql.join(
              createdDocReqIds.map((id) => sql`${id}`),
              sql`, `,
            )})`,
          );
        }
        if (createdAttemptIds.length) {
          await database.execute(
            sql`DELETE FROM intellidocqe.step_results WHERE attempt_id IN (${sql.join(
              createdAttemptIds.map((id) => sql`${id}`),
              sql`, `,
            )})`,
          );
          await database.execute(
            sql`DELETE FROM intellidocqe.execution_events WHERE attempt_id IN (${sql.join(
              createdAttemptIds.map((id) => sql`${id}`),
              sql`, `,
            )})`,
          );
          await database.execute(
            sql`DELETE FROM intellidocqe.scenario_attempts WHERE id IN (${sql.join(
              createdAttemptIds.map((id) => sql`${id}`),
              sql`, `,
            )})`,
          );
        }
        await database.execute(
          sql`DELETE FROM intellidocqe.scenario_runs WHERE project_id = ${projectId}`,
        );
        if (createdBatchIds.length) {
          await database.execute(
            sql`DELETE FROM intellidocqe.execution_batches WHERE id IN (${sql.join(
              createdBatchIds.map((id) => sql`${id}`),
              sql`, `,
            )})`,
          );
        }
        await database.execute(
          sql`DELETE FROM intellidocqe.automation_bindings WHERE id = ${bindingId}`,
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
          sql`DELETE FROM intellidocqe.baseline_versions WHERE baseline_id IN (${baseline1Id}, ${baseline2Id})`,
        );
        await database.execute(
          sql`DELETE FROM intellidocqe.baselines WHERE id IN (${baseline1Id}, ${baseline2Id})`,
        );
        await database.execute(
          sql`DELETE FROM intellidocqe.projects WHERE id = ${projectId}`,
        );
        const uniqueArt = [...new Set(createdArtifactIds)];
        if (uniqueArt.length) {
          await database.execute(
            sql`DELETE FROM intellidocqe.artifacts WHERE id IN (${sql.join(
              uniqueArt.map((id) => sql`${id}`),
              sql`, `,
            )})`,
          );
        }
      } finally {
        await close();
        await rm(dir, { recursive: true, force: true });
      }
    }
  },
);

import assert from 'node:assert/strict';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/**
 * Standalone production workflow verification & demo seeder.
 * Strictly outside apps/web: simulates an external automation framework
 * driving the real HTTP API while the real worker retrieves, compares,
 * and reports PDF outcomes.
 *
 * Usage:
 *   API_URL=http://127.0.0.1:3000 LOCAL_DOCUMENT_DIR=./local-documents node scripts/workflow-e2e.mjs [--keep]
 */

const apiBase = (process.env.API_URL ?? 'http://127.0.0.1:3000').replace(
  /\/+$/,
  '',
);
const localDocDir = resolve(
  process.env.LOCAL_DOCUMENT_DIR ?? './local-documents',
);
const webBase = (process.env.WEB_URL ?? 'http://127.0.0.1:5173').replace(
  /\/+$/,
  '',
);
const keep = process.argv.includes('--keep');
const pollTimeoutMs = Number(process.env.WORKFLOW_TIMEOUT_MS ?? 30_000);

function escapePdfText(text) {
  return text
    .replaceAll('\\', '\\\\')
    .replaceAll('(', '\\(')
    .replaceAll(')', '\\)');
}

function buildPdf(lines) {
  const ops = lines
    .map(
      (line, idx) =>
        `BT /F1 12 Tf 72 ${720 - idx * 18} Td (${escapePdfText(line)}) Tj ET`,
    )
    .join('\n');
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
  const xrefOffset = Buffer.byteLength(out, 'utf8');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objs.length; i += 1) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(out, 'utf8');
}

async function httpJson(url, init = {}) {
  const headers = {
    ...(init.body && typeof init.body === 'string'
      ? { 'content-type': 'application/json' }
      : {}),
    ...init.headers,
  };
  const res = await fetch(url, { ...init, headers });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = text;
  }
  return { status: res.status, json, text };
}

async function publishPdfAtomically(docId, bytes) {
  await mkdir(localDocDir, { recursive: true });
  const tmpPath = join(localDocDir, `${docId}.pdf.tmp`);
  const finalPath = join(localDocDir, `${docId}.pdf`);
  await writeFile(tmpPath, bytes);
  await rename(tmpPath, finalPath);
  return finalPath;
}

async function waitForComparison(runId) {
  const deadline = Date.now() + pollTimeoutMs;
  while (Date.now() < deadline) {
    const res = await httpJson(
      `${apiBase}/api/v1/reports/comparisons/${runId}`,
    );
    assert.equal(
      res.status,
      200,
      `GET /reports/comparisons/${runId} failed: ${res.status} ${res.text}`,
    );
    const status = res.json.comparisonStatus;
    if (
      status === 'completed' ||
      status === 'failed' ||
      status === 'timed_out'
    ) {
      return res.json;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(
    `Timed out waiting for comparison ${runId} after ${pollTimeoutMs}ms`,
  );
}

async function main() {
  const suffix = `${Date.now()}`;
  const createdFiles = [];
  let projectId = '';
  let baselineId = '';

  try {
    // 1. Verify API & dependencies are ready
    const ready = await httpJson(`${apiBase}/ready`);
    assert.equal(
      ready.status,
      200,
      `/ready returned ${ready.status}: ${ready.text}`,
    );
    assert.equal(ready.json.status, 'ready', 'API is not ready');
    assert.equal(ready.json.database, 'ok', 'Database is not ok');
    assert.equal(ready.json.storage, 'ok', 'Storage is not ok');

    // 2. Create project, section level, section, test case, and linked tag
    const project = await httpJson(`${apiBase}/api/v1/mvp/projects`, {
      method: 'POST',
      body: JSON.stringify({
        project_key: `WORKFLOW_${suffix}`,
        name: 'Billing Portal Demo',
      }),
    });
    assert.equal(project.status, 201, project.text);
    projectId = project.json.id;

    const level = await httpJson(`${apiBase}/api/v1/mvp/project_node_types`, {
      method: 'POST',
      body: JSON.stringify({
        project_id: projectId,
        type_key: 'module',
        label: 'Module',
        depth: 1,
      }),
    });
    assert.equal(level.status, 201, level.text);

    const section = await httpJson(`${apiBase}/api/v1/mvp/project_nodes`, {
      method: 'POST',
      body: JSON.stringify({
        project_id: projectId,
        node_type_id: level.json.id,
        node_key: 'invoices',
        name: 'Invoices',
      }),
    });
    assert.equal(section.status, 201, section.text);

    const testCase = await httpJson(`${apiBase}/api/v1/mvp/test_cases`, {
      method: 'POST',
      body: JSON.stringify({
        project_id: projectId,
        node_id: section.json.id,
        case_key: 'TC_MONTHLY_INVOICE',
        name: 'Monthly invoice matches approved PDF',
      }),
    });
    assert.equal(testCase.status, 201, testCase.text);

    const binding = await httpJson(
      `${apiBase}/api/v1/mvp/automation_bindings`,
      {
        method: 'POST',
        body: JSON.stringify({
          test_case_id: testCase.json.id,
          framework: 'cucumber-jvm',
          repository: 'acme/billing-tests',
          scenario_key: 'invoice.monthly.pdf',
          tag: '@invoice_pdf',
        }),
      },
    );
    assert.equal(binding.status, 201, binding.text);

    // 3. Create approved PDF baseline & upload v1
    const goldenBytes = buildPdf([
      'IntelliDocQE Invoice #1001',
      'Customer: Acme Corp',
      'Total Due: $125.00',
    ]);
    const mismatchBytes = buildPdf([
      'IntelliDocQE Invoice #1001',
      'Customer: Acme Corp',
      'Total Due: $199.00',
    ]);

    const baseline = await httpJson(`${apiBase}/api/v1/baselines`, {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        documentType: 'invoice',
        name: 'Monthly invoice template',
      }),
    });
    assert.equal(baseline.status, 201, baseline.text);
    baselineId = baseline.json.id;

    const uploaded = await httpJson(
      `${apiBase}/api/v1/baselines/${baselineId}/versions/upload?version=1`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/pdf' },
        body: goldenBytes,
      },
    );
    assert.equal(uploaded.status, 201, uploaded.text);
    const baselineVersionId = uploaded.json.version.id;

    // 4. Drive two full non-blocking runs (match & mismatch)
    async function runScenario({ label, environment, docId, pdfBytes }) {
      const batch = await httpJson(`${apiBase}/api/v1/mvp/execution_batches`, {
        method: 'POST',
        body: JSON.stringify({
          project_id: projectId,
          external_run_id: `nightly-${label}-${suffix}`,
          framework: 'cucumber-jvm',
          environment,
        }),
      });
      assert.equal(batch.status, 201, batch.text);

      const scenarioRun = await httpJson(
        `${apiBase}/api/v1/mvp/scenario_runs`,
        {
          method: 'POST',
          body: JSON.stringify({
            project_id: projectId,
            batch_id: batch.json.id,
            test_case_id: testCase.json.id,
            example_key: label,
            external_execution_id: `exec-${label}-${suffix}`,
            tags: ['@invoice_pdf'],
          }),
        },
      );
      assert.equal(scenarioRun.status, 201, scenarioRun.text);

      const attempt = await httpJson(
        `${apiBase}/api/v1/mvp/scenario_attempts`,
        {
          method: 'POST',
          body: JSON.stringify({
            scenario_run_id: scenarioRun.json.id,
            attempt_number: 1,
          }),
        },
      );
      assert.equal(attempt.status, 201, attempt.text);

      const step = await httpJson(`${apiBase}/api/v1/mvp/step_results`, {
        method: 'POST',
        body: JSON.stringify({
          attempt_id: attempt.json.id,
          sequence_no: 1,
          name: 'Generate monthly invoice PDF',
          status: 'passed',
          duration_ms: 420,
        }),
      });
      assert.equal(step.status, 201, step.text);

      const docReq = await httpJson(`${apiBase}/api/v1/mvp/document_requests`, {
        method: 'POST',
        body: JSON.stringify({
          attempt_id: attempt.json.id,
          request_key: `req-${label}`,
          document_type: 'invoice',
          source_type: 'local',
          source_reference: docId,
          mode: 'fetch-only',
          deadline_at: new Date(Date.now() + 600_000).toISOString(),
        }),
      });
      assert.equal(docReq.status, 201, docReq.text);

      const cmp = await httpJson(`${apiBase}/api/v1/comparison-runs`, {
        method: 'POST',
        headers: { 'Idempotency-Key': `wf-${label}-${suffix}` },
        body: JSON.stringify({
          baselineVersionId,
          source: { type: 'local', documentId: docId },
          comparisonOptions: { ignoreWhitespace: false },
          timeoutSeconds: 60,
          scenarioAttemptId: attempt.json.id,
          documentRequestId: docReq.json.id,
        }),
      });
      assert.equal(cmp.status, 201, cmp.text);

      // Non-blocking: finish the automation attempt before the PDF is published.
      const finished = await httpJson(
        `${apiBase}/api/v1/mvp/scenario_attempts/${attempt.json.id}/finish`,
        {
          method: 'POST',
          body: JSON.stringify({ status: 'passed', duration_ms: 510 }),
        },
      );
      assert.equal(finished.status, 200, finished.text);

      const event = await httpJson(`${apiBase}/api/v1/mvp/execution_events`, {
        method: 'POST',
        body: JSON.stringify({
          attempt_id: attempt.json.id,
          event_key: `evt-${label}-${suffix}`,
          event_type: 'comparison.queued',
          safe_metadata: { note: 'non-blocking handoff' },
        }),
      });
      assert.equal(event.status, 201, event.text);

      const evUpload = await httpJson(
        `${apiBase}/api/v1/mvp/evidence-upload/attempt/${attempt.json.id}?kind=log`,
        {
          method: 'POST',
          headers: { 'content-type': 'text/plain' },
          body: `Workflow verification log for ${label} run.\n`,
        },
      );
      assert.equal(evUpload.status, 201, evUpload.text);

      const batchDone = await httpJson(
        `${apiBase}/api/v1/mvp/execution_batches/${batch.json.id}/finish`,
        {
          method: 'POST',
          body: JSON.stringify({ status: 'passed' }),
        },
      );
      assert.equal(batchDone.status, 200, batchDone.text);

      // Now simulate external PDF generation completing asynchronously.
      createdFiles.push(await publishPdfAtomically(docId, pdfBytes));

      const detail = await waitForComparison(cmp.json.id);
      return {
        batchId: batch.json.id,
        attemptId: attempt.json.id,
        comparisonId: cmp.json.id,
        detail,
      };
    }

    const matchRun = await runScenario({
      label: 'match',
      environment: 'qa',
      docId: `wf-match-${suffix}`,
      pdfBytes: goldenBytes,
    });
    const mismatchRun = await runScenario({
      label: 'mismatch',
      environment: 'qa',
      docId: `wf-mismatch-${suffix}`,
      pdfBytes: mismatchBytes,
    });

    // 5. Verify separate statuses and report excerpts via HTTP
    assert.equal(matchRun.detail.comparisonStatus, 'completed');
    assert.equal(matchRun.detail.comparisonVerdict, 'match');
    assert.equal(matchRun.detail.findingsTotal, 0);

    assert.equal(mismatchRun.detail.comparisonStatus, 'completed');
    assert.equal(mismatchRun.detail.comparisonVerdict, 'mismatch');
    assert.ok(
      mismatchRun.detail.findingsTotal >= 1,
      'Expected mismatch finding',
    );

    const reportEv = mismatchRun.detail.evidence.find(
      (e) => e.kind === 'report',
    );
    assert.ok(
      reportEv,
      'Expected comparison report attachment on mismatch run',
    );
    const reportRes = await fetch(`${apiBase}${reportEv.downloadUrl}`);
    assert.equal(reportRes.status, 200);
    const reportJson = await reportRes.json();
    const textDiff = reportJson.findings.find(
      (f) => f.category === 'text_mismatch',
    );
    assert.ok(textDiff, 'Expected text_mismatch finding in report JSON');
    assert.match(textDiff.details.expectedExcerpt, /\$125\.00/);
    assert.match(textDiff.details.actualExcerpt, /\$199\.00/);

    const summary = await httpJson(
      `${apiBase}/api/v1/reports/projects/${projectId}/summary`,
    );
    assert.equal(summary.status, 200, summary.text);
    assert.equal(summary.json.automation.passed, 2);
    assert.equal(summary.json.comparison.completed, 2);
    assert.equal(summary.json.comparison.match, 1);
    assert.equal(summary.json.comparison.mismatch, 1);

    const output = {
      ok: true,
      kept: keep,
      projectId,
      baselineId,
      baselineVersionId,
      matchRun: {
        attemptId: matchRun.attemptId,
        comparisonId: matchRun.comparisonId,
        verdict: matchRun.detail.comparisonVerdict,
      },
      mismatchRun: {
        attemptId: mismatchRun.attemptId,
        comparisonId: mismatchRun.comparisonId,
        verdict: mismatchRun.detail.comparisonVerdict,
        findings: mismatchRun.detail.findingsTotal,
      },
      urls: {
        overview: `${webBase}/`,
        testRuns: `${webBase}/runs`,
        approvedPdf: `${webBase}/baselines/${baselineId}`,
        matchComparison: `${webBase}/comparisons/${matchRun.comparisonId}`,
        mismatchComparison: `${webBase}/comparisons/${mismatchRun.comparisonId}`,
        mismatchAttempt: `${webBase}/attempts/${mismatchRun.attemptId}`,
      },
    };
    console.log(JSON.stringify(output, null, 2));
  } finally {
    if (!keep) {
      await Promise.all(
        createdFiles.map((f) => rm(f, { force: true }).catch(() => {})),
      );
      if (projectId) {
        await httpJson(`${apiBase}/api/v1/mvp/projects/${projectId}/archive`, {
          method: 'POST',
        }).catch(() => {});
      }
      if (baselineId) {
        await httpJson(`${apiBase}/api/v1/baselines/${baselineId}/archive`, {
          method: 'POST',
        }).catch(() => {});
      }
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});

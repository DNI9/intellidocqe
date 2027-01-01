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

    // 4. Drive two single-call triggered runs (match & mismatch)
    async function runScenario({ label, environment, docId, pdfBytes }) {
      const idemKey = `wf-trig-${label}-${suffix}`;
      const triggerBody = {
        binding: {
          framework: 'cucumber-jvm',
          repository: 'acme/billing-tests',
          tag: '@invoice_pdf',
        },
        environment,
        documentType: 'invoice',
        sourceReference: docId,
        exampleKey: label,
        timeoutSeconds: 60,
        steps: [
          {
            sequenceNo: 1,
            name: 'Trigger monthly invoice PDF',
            status: 'passed',
            durationMs: 420,
          },
        ],
        payload: {
          invoiceNumber: `INV-${label.toUpperCase()}`,
          customer: 'Acme Corp',
        },
      };

      const trig = await httpJson(`${apiBase}/api/v1/triggers`, {
        method: 'POST',
        headers: { 'Idempotency-Key': idemKey },
        body: JSON.stringify(triggerBody),
      });
      assert.equal(trig.status, 201, trig.text);
      assert.equal(trig.json.reused, false);
      assert.equal(trig.json.automationStatus, 'passed');

      // Verify idempotent replay returns 200 with the same attempt/comparison IDs
      const replay = await httpJson(`${apiBase}/api/v1/triggers`, {
        method: 'POST',
        headers: { 'Idempotency-Key': idemKey },
        body: JSON.stringify(triggerBody),
      });
      assert.equal(replay.status, 200, replay.text);
      assert.equal(replay.json.reused, true);
      assert.equal(replay.json.attemptId, trig.json.attemptId);
      assert.equal(replay.json.comparisonRunId, trig.json.comparisonRunId);

      // Before publishing the PDF, confirm worker transitions the request to submitted/waiting.
      let sawWaitingOrSubmitted = false;
      const waitDeadline = Date.now() + 10_000;
      while (Date.now() < waitDeadline) {
        const [attemptRes, summaryRes] = await Promise.all([
          httpJson(`${apiBase}/api/v1/reports/attempts/${trig.json.attemptId}`),
          httpJson(`${apiBase}/api/v1/reports/projects/${projectId}/summary`),
        ]);
        assert.equal(attemptRes.status, 200, attemptRes.text);
        assert.equal(summaryRes.status, 200, summaryRes.text);
        const docStatus = attemptRes.json.documentRequests?.[0]?.status;
        if (
          docStatus === 'submitted' &&
          summaryRes.json.comparison.waiting >= 1
        ) {
          sawWaitingOrSubmitted = true;
          break;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      assert.ok(
        sawWaitingOrSubmitted,
        `Expected ${label} run to reach document status "submitted" and summary.waiting >= 1 before PDF publish`,
      );

      // Now simulate external PDF generation completing asynchronously.
      createdFiles.push(await publishPdfAtomically(docId, pdfBytes));

      const detail = await waitForComparison(trig.json.comparisonRunId);
      const eventsRes = await httpJson(
        `${apiBase}/api/v1/reports/attempts/${trig.json.attemptId}/events?limit=50`,
      );
      assert.equal(eventsRes.status, 200, eventsRes.text);
      const eventTypes = new Set(eventsRes.json.items.map((e) => e.eventType));
      assert.ok(
        eventTypes.has('workflow.triggered'),
        `Expected workflow.triggered event in ${[...eventTypes].join(', ')}`,
      );
      assert.ok(
        eventTypes.has('document.submitted'),
        `Expected document.submitted event in ${[...eventTypes].join(', ')}`,
      );
      assert.ok(
        eventTypes.has('comparison.completed'),
        `Expected comparison.completed event in ${[...eventTypes].join(', ')}`,
      );

      const attemptDone = await httpJson(
        `${apiBase}/api/v1/reports/attempts/${trig.json.attemptId}`,
      );
      assert.equal(attemptDone.status, 200, attemptDone.text);
      assert.equal(attemptDone.json.documentRequests?.[0]?.status, 'ready');
      assert.ok(
        (attemptDone.json.documentAttempts?.length ?? 0) >= 2,
        'Expected submit + retrieve document request attempts',
      );

      return {
        batchId: trig.json.batchId,
        attemptId: trig.json.attemptId,
        comparisonId: trig.json.comparisonRunId,
        detail,
        eventCount: eventsRes.json.items.length,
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

    // 5. Verify separate statuses, report excerpts, and project events via HTTP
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

    const [summary, projectEvents] = await Promise.all([
      httpJson(`${apiBase}/api/v1/reports/projects/${projectId}/summary`),
      httpJson(
        `${apiBase}/api/v1/reports/projects/${projectId}/events?limit=20`,
      ),
    ]);
    assert.equal(summary.status, 200, summary.text);
    assert.equal(summary.json.automation.passed, 2);
    assert.equal(summary.json.comparison.completed, 2);
    assert.equal(summary.json.comparison.match, 1);
    assert.equal(summary.json.comparison.mismatch, 1);
    assert.equal(projectEvents.status, 200, projectEvents.text);
    assert.ok(
      projectEvents.json.items.length >= 6,
      'Expected project activity events across both triggered runs',
    );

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
        events: matchRun.eventCount,
      },
      mismatchRun: {
        attemptId: mismatchRun.attemptId,
        comparisonId: mismatchRun.comparisonId,
        verdict: mismatchRun.detail.comparisonVerdict,
        findings: mismatchRun.detail.findingsTotal,
        events: mismatchRun.eventCount,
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

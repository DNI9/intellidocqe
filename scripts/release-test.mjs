import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  utimes,
  writeFile,
} from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import pg from 'pg';
import { createLocalArtifactStorage } from '@intellidocqe/artifact-storage';
import { readDatabaseUrl } from '@intellidocqe/persistence';

const execFileAsync = promisify(execFile);
const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));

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

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

async function getFreePort() {
  return new Promise((resolvePort, reject) => {
    const server = net.createServer();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Could not bind free port')));
        return;
      }
      const { port } = addr;
      server.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

function withDatabaseName(baseUrl, dbName) {
  const u = new URL(baseUrl);
  u.pathname = `/${dbName}`;
  return u.toString();
}

async function runMigrate(dbUrl) {
  await execFileAsync(
    process.execPath,
    ['packages/persistence/scripts/migrate.mjs'],
    {
      cwd: repoRoot,
      env: { ...process.env, DATABASE_URL: dbUrl },
    },
  );
}

async function publishAtomic(dir, docId, bytes) {
  const tmp = join(dir, `${docId}.pdf.tmp`);
  const target = join(dir, `${docId}.pdf`);
  await writeFile(tmp, bytes);
  await rename(tmp, target);
}

async function waitFor(predicate, label, timeoutMs = 20_000, intervalMs = 150) {
  const deadline = Date.now() + timeoutMs;
  let lastError;
  while (Date.now() < deadline) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch (error) {
      lastError = error;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  const suffix = lastError
    ? ` (last error: ${lastError.message ?? lastError})`
    : '';
  throw new Error(`Timed out waiting for ${label}${suffix}`);
}

function spawnService(entry, env, label) {
  const child = spawn(process.execPath, [entry], {
    cwd: repoRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (chunk) => {
    stdout += chunk.toString('utf8');
  });
  child.stderr.on('data', (chunk) => {
    stderr += chunk.toString('utf8');
  });
  const exitPromise = new Promise((resolveExit) => {
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });
  return {
    child,
    label,
    getOutput: () => ({ stdout, stderr }),
    exitPromise,
    async stopGracefully() {
      if (child.exitCode !== null || child.signalCode !== null) {
        return exitPromise;
      }
      child.kill('SIGTERM');
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill('SIGKILL');
        }
      }, 12_000);
      try {
        return await exitPromise;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

async function httpJson(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { 'content-type': 'application/json' } : {}),
      ...options.headers,
    },
  });
  const text = await res.text();
  let json = null;
  if (text.length > 0) {
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
  }
  return { status: res.status, headers: res.headers, json, text };
}

async function verifyLegacyUpgrade(adminClient, baseUrl, suffix) {
  const upgDbName = `intellidocqe_upg_${suffix}`;
  const upgUrl = withDatabaseName(baseUrl, upgDbName);
  await adminClient.query(`CREATE DATABASE "${upgDbName}"`);
  try {
    const client = new pg.Client({ connectionString: upgUrl });
    await client.connect();
    try {
      // Apply only 0000 and 0001 manually to simulate a legacy database.
      const drizzleDir = join(repoRoot, 'packages/persistence/drizzle');
      for (const file of ['0000_database_foundation.sql', '0001_run_api.sql']) {
        const raw = await readFile(join(drizzleDir, file), 'utf8');
        for (const stmt of raw.split('--> statement-breakpoint')) {
          const trimmed = stmt.trim();
          if (trimmed) await client.query(trimmed);
        }
      }
      await client.query(`
        CREATE SCHEMA IF NOT EXISTS drizzle;
        CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
          id serial PRIMARY KEY,
          hash text NOT NULL,
          created_at bigint
        );
      `);
      const journal = JSON.parse(
        await readFile(join(drizzleDir, 'meta/_journal.json'), 'utf8'),
      );
      for (const entry of journal.entries.filter((e) => e.idx <= 1)) {
        const sqlText = await readFile(
          join(drizzleDir, `${entry.tag}.sql`),
          'utf8',
        );
        await client.query(
          `INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)`,
          [sha256(sqlText), entry.when],
        );
      }

      const artId = randomUUID();
      const baselineId = randomUUID();
      const bvId = randomUUID();
      await client.query(
        `INSERT INTO intellidocqe.artifacts (id, storage_key, sha256, size_bytes) VALUES ($1, $2, $3, $4)`,
        [artId, 'aa/legacy.pdf', 'a'.repeat(64), 123],
      );
      await client.query(
        `INSERT INTO intellidocqe.baselines (id, name) VALUES ($1, 'Legacy Golden')`,
        [baselineId],
      );
      await client.query(
        `INSERT INTO intellidocqe.baseline_versions (id, baseline_id, version, artifact_id) VALUES ($1, $2, 1, $3)`,
        [bvId, baselineId, artId],
      );

      const legacyCases = [
        ['queued', null, null],
        ['completed', 'match', null],
        ['completed', 'mismatch', null],
        ['failed', null, 'INVALID_PDF'],
        ['timed_out', null, 'TIMEOUT'],
      ];
      const seededIds = [];
      for (const [i, [status, verdict, failureCode]] of legacyCases.entries()) {
        const id = randomUUID();
        seededIds.push({ id, status, verdict, failureCode });
        await client.query(
          `INSERT INTO intellidocqe.comparison_runs (
            id, baseline_version_id, source_type, source_reference, settings, deadline_at,
            status, verdict, failure_code, generated_artifact_id, report_artifact_id, finished_at
          ) VALUES ($1, $2, 'local', $3, '{"ignoreWhitespace":false}'::jsonb, statement_timestamp() + interval '1 hour', $4, $5, $6, $7, $8, CASE WHEN $4 = 'queued' THEN NULL ELSE statement_timestamp() END)`,
          [
            id,
            bvId,
            `legacy_doc_${i}`,
            status,
            verdict,
            failureCode,
            status === 'completed' ? artId : null,
            status === 'completed' ? artId : null,
          ],
        );
      }

      // Upgrade from 0001 -> 0010 twice.
      await runMigrate(upgUrl);
      await runMigrate(upgUrl);

      const countRes = await client.query(
        `SELECT COUNT(*)::int AS cnt FROM drizzle.__drizzle_migrations`,
      );
      assert.equal(countRes.rows[0].cnt, 11);

      const blRes = await client.query(
        `SELECT project_id, document_type, archived_at FROM intellidocqe.baselines WHERE id = $1`,
        [baselineId],
      );
      assert.equal(blRes.rowCount, 1);
      assert.equal(blRes.rows[0].project_id, null);
      assert.equal(blRes.rows[0].document_type, null);
      assert.equal(blRes.rows[0].archived_at, null);

      for (const item of seededIds) {
        const rowRes = await client.query(
          `SELECT status, verdict, failure_code, baseline_version_id, scenario_attempt_id, document_request_id
           FROM intellidocqe.comparison_runs WHERE id = $1`,
          [item.id],
        );
        assert.equal(rowRes.rowCount, 1);
        const r = rowRes.rows[0];
        assert.equal(r.status, item.status);
        assert.equal(r.verdict, item.verdict);
        assert.equal(r.failure_code, item.failureCode);
        assert.equal(r.baseline_version_id, bvId);
        assert.equal(r.scenario_attempt_id, null);
        assert.equal(r.document_request_id, null);
      }
      console.log(
        '[release-test] Legacy upgrade 0000-0001 -> 0010 verified (5 legacy rows & baseline intact, repeat migration no-op)',
      );
    } finally {
      await client.end();
    }
  } finally {
    await adminClient.query(`DROP DATABASE IF EXISTS "${upgDbName}"`);
  }
}

async function main() {
  const baseUrl = readDatabaseUrl(process.env.DATABASE_URL);
  const adminUrl = withDatabaseName(baseUrl, 'postgres');
  const suffix = randomUUID().replaceAll('-', '').slice(0, 10);
  const e2eDbName = `intellidocqe_e2e_${suffix}`;
  const e2eUrl = withDatabaseName(baseUrl, e2eDbName);

  const sourceDir = await mkdtemp(join(tmpdir(), 'iqe-rel-src-'));
  const artifactDir = await mkdtemp(join(tmpdir(), 'iqe-rel-art-'));

  const adminClient = new pg.Client({ connectionString: adminUrl });
  await adminClient.connect();

  let apiProc;
  let workerProc;
  let worker2Proc;

  try {
    // 1. Verify legacy upgrade path (0000-0001 -> 0010).
    await verifyLegacyUpgrade(adminClient, baseUrl, suffix);

    // 2. Create fresh disposable E2E database and migrate twice.
    await adminClient.query(`CREATE DATABASE "${e2eDbName}"`);
    await runMigrate(e2eUrl);
    await runMigrate(e2eUrl);
    console.log(
      '[release-test] Fresh DB migrated twice through 0010 (idempotent)',
    );

    const goldenBytes = buildPdf('IntelliDocQE Golden Policy 100');
    const storage = createLocalArtifactStorage(artifactDir);

    // 3. Start compiled API and active worker processes.
    const port = await getFreePort();
    const apiBase = `http://127.0.0.1:${port}`;
    apiProc = spawnService(
      'apps/api/dist/index.js',
      {
        ...process.env,
        NODE_ENV: 'test',
        HOST: '127.0.0.1',
        PORT: String(port),
        LOG_LEVEL: 'info',
        DATABASE_URL: e2eUrl,
        LOCAL_DOCUMENT_API_ENABLED: 'true',
        LOCAL_DOCUMENT_DIR: sourceDir,
        ARTIFACT_STORAGE_DIR: artifactDir,
        SHUTDOWN_TIMEOUT_MS: '10000',
      },
      'api',
    );
    workerProc = spawnService(
      'apps/worker/dist/index.js',
      {
        ...process.env,
        NODE_ENV: 'test',
        LOG_LEVEL: 'info',
        DATABASE_URL: e2eUrl,
        LOCAL_DOCUMENT_DIR: sourceDir,
        ARTIFACT_STORAGE_DIR: artifactDir,
        WORKER_CONCURRENCY: '2',
        WORKER_POLL_INTERVAL_MS: '100',
        WORKER_MAX_POLL_BACKOFF_MS: '200',
        WORKER_LEASE_SECONDS: '5',
        SHUTDOWN_TIMEOUT_MS: '10000',
      },
      'worker-1',
    );

    await waitFor(async () => {
      const r = await httpJson(`${apiBase}/ready`);
      return (
        r.status === 200 &&
        r.json?.status === 'ready' &&
        r.json?.database === 'ok' &&
        r.json?.storage === 'ok'
      );
    }, 'API /ready');
    await waitFor(
      async () =>
        workerProc.getOutput().stdout.includes('"mode":"active"') &&
        workerProc.getOutput().stdout.includes('worker ready'),
      'worker-1 active',
    );
    assert.equal((await httpJson(`${apiBase}/health`)).status, 200);
    console.log('[release-test] API /ready and worker-1 active confirmed');

    // 4. Seed project hierarchy + automation binding via HTTP.
    const project = await httpJson(`${apiBase}/api/v1/mvp/projects`, {
      method: 'POST',
      body: JSON.stringify({ project_key: 'REL', name: 'Release Test' }),
    });
    assert.equal(project.status, 201);
    const projectId = project.json.id;

    const lobType = await httpJson(`${apiBase}/api/v1/mvp/project_node_types`, {
      method: 'POST',
      body: JSON.stringify({
        project_id: projectId,
        type_key: 'lob',
        label: 'LOB',
        depth: 1,
      }),
    });
    assert.equal(lobType.status, 201);

    const lobNode = await httpJson(`${apiBase}/api/v1/mvp/project_nodes`, {
      method: 'POST',
      body: JSON.stringify({
        project_id: projectId,
        node_type_id: lobType.json.id,
        node_key: 'auto',
        name: 'Auto Insurance',
      }),
    });
    assert.equal(lobNode.status, 201);

    const testCase = await httpJson(`${apiBase}/api/v1/mvp/test_cases`, {
      method: 'POST',
      body: JSON.stringify({
        project_id: projectId,
        node_id: lobNode.json.id,
        case_key: 'TC-REL-1',
        name: 'Policy Issuance PDF',
      }),
    });
    assert.equal(testCase.status, 201);

    const binding = await httpJson(
      `${apiBase}/api/v1/mvp/automation_bindings`,
      {
        method: 'POST',
        body: JSON.stringify({
          test_case_id: testCase.json.id,
          framework: 'generic-http',
          repository: 'external-tests',
          scenario_key: 'policy-issue',
          tag: '@qe_case_rel_1',
        }),
      },
    );
    assert.equal(binding.status, 201);

    const resolved = await httpJson(
      `${apiBase}/api/v1/mvp/automation-bindings/resolve?framework=generic-http&repository=external-tests&tag=@qe_case_rel_1`,
    );
    assert.equal(resolved.status, 200);
    assert.equal(resolved.json.testCase.id, testCase.json.id);

    // 4b. Create golden baseline and upload approved PDF revision over HTTP.
    const blRes = await httpJson(`${apiBase}/api/v1/baselines`, {
      method: 'POST',
      body: JSON.stringify({
        name: 'Release Golden',
        projectId,
        documentType: 'policy',
      }),
    });
    assert.equal(blRes.status, 201);
    const baselineId = blRes.json.id;

    const blUploadRes = await fetch(
      `${apiBase}/api/v1/baselines/${baselineId}/versions/upload`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/pdf' },
        body: goldenBytes,
      },
    );
    assert.equal(blUploadRes.status, 201);
    const blUploadJson = await blUploadRes.json();
    const baselineVersionId = blUploadJson.version.id;
    const goldenStorageKey = blUploadJson.version.artifact.storageKey;
    assert.equal(blUploadJson.version.version, 1);

    const blVersionsRes = await httpJson(
      `${apiBase}/api/v1/baselines/${baselineId}/versions`,
    );
    assert.equal(blVersionsRes.status, 200);
    assert.equal(blVersionsRes.json.items.length, 1);

    const blDlRes = await fetch(
      `${apiBase}${blUploadJson.version.downloadUrl}`,
    );
    assert.equal(blDlRes.status, 200);
    assert.equal(blDlRes.headers.get('cache-control'), 'no-store');
    assert.equal(blDlRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(
      sha256(Buffer.from(await blDlRes.arrayBuffer())),
      blUploadJson.version.artifact.sha256,
    );
    console.log(
      '[release-test] Baseline created, uploaded, listed, and verified over HTTP',
    );

    // 5. Batch stays 'running' throughout; helper creates run+attempt+step+docReq+comparison.
    const batch = await httpJson(`${apiBase}/api/v1/mvp/execution_batches`, {
      method: 'POST',
      body: JSON.stringify({
        project_id: projectId,
        external_run_id: `rel-batch-${suffix}`,
        framework: 'generic-http',
        environment: 'staging',
        git_commit: 'deadbeef',
        ci_id: 'ci-42',
      }),
    });
    assert.equal(batch.status, 201);

    async function createScenarioFlow({
      execId,
      exampleKey,
      attemptNumber = 1,
      docId,
      timeoutSeconds = 60,
      idempotencyKey,
      existingRunId,
    }) {
      let scenarioRunId = existingRunId;
      if (!scenarioRunId) {
        const sr = await httpJson(`${apiBase}/api/v1/mvp/scenario_runs`, {
          method: 'POST',
          body: JSON.stringify({
            project_id: projectId,
            batch_id: batch.json.id,
            test_case_id: testCase.json.id,
            example_key: exampleKey,
            external_execution_id: execId,
            tags: ['@qe_case_rel_1'],
          }),
        });
        assert.equal(sr.status, 201);
        scenarioRunId = sr.json.id;
      }
      const attempt = await httpJson(
        `${apiBase}/api/v1/mvp/scenario_attempts`,
        {
          method: 'POST',
          body: JSON.stringify({
            scenario_run_id: scenarioRunId,
            attempt_number: attemptNumber,
          }),
        },
      );
      assert.equal(attempt.status, 201);

      const step = await httpJson(`${apiBase}/api/v1/mvp/step_results`, {
        method: 'POST',
        body: JSON.stringify({
          attempt_id: attempt.json.id,
          sequence_no: 1,
          name: 'Request document generation',
          status: 'passed',
          duration_ms: 120,
        }),
      });
      assert.equal(step.status, 201);

      const docReq = await httpJson(`${apiBase}/api/v1/mvp/document_requests`, {
        method: 'POST',
        body: JSON.stringify({
          attempt_id: attempt.json.id,
          request_key: `req-${docId}`,
          document_type: 'policy',
          source_type: 'local',
          source_reference: docId,
          mode: 'fetch-only',
          correlation_id: `corr-${docId}`,
          deadline_at: new Date(
            Date.now() + timeoutSeconds * 1000,
          ).toISOString(),
        }),
      });
      assert.equal(docReq.status, 201);

      const cmpPayload = {
        baselineVersionId,
        source: { type: 'local', documentId: docId },
        comparisonOptions: { ignoreWhitespace: false },
        timeoutSeconds,
        scenarioAttemptId: attempt.json.id,
        documentRequestId: docReq.json.id,
      };
      const cmp = await httpJson(`${apiBase}/api/v1/comparison-runs`, {
        method: 'POST',
        headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {},
        body: JSON.stringify(cmpPayload),
      });
      assert.equal(cmp.status, 201);

      return {
        scenarioRunId,
        attemptId: attempt.json.id,
        docReqId: docReq.json.id,
        cmpId: cmp.json.id,
        cmpPayload,
      };
    }

    // 6. Scenario A: Match + non-blocking completion + idempotency + post-attempt events.
    const docMatch = `rel_match_${suffix}`;
    const flowMatch = await createScenarioFlow({
      execId: 'exec-match',
      exampleKey: 'row-ca',
      docId: docMatch,
      idempotencyKey: `idem-match-${suffix}`,
    });

    // Idempotent replay (200) and conflict (409).
    const replay = await httpJson(`${apiBase}/api/v1/comparison-runs`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `idem-match-${suffix}` },
      body: JSON.stringify(flowMatch.cmpPayload),
    });
    assert.equal(replay.status, 200);
    assert.equal(replay.json.id, flowMatch.cmpId);
    const conflict = await httpJson(`${apiBase}/api/v1/comparison-runs`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `idem-match-${suffix}` },
      body: JSON.stringify({ ...flowMatch.cmpPayload, timeoutSeconds: 120 }),
    });
    assert.equal(conflict.status, 409);

    // Mark attempt 'passed' immediately before publishing PDF.
    const finishMatch = await httpJson(
      `${apiBase}/api/v1/mvp/scenario_attempts/${flowMatch.attemptId}/finish`,
      {
        method: 'POST',
        body: JSON.stringify({ status: 'passed', duration_ms: 250 }),
      },
    );
    assert.equal(finishMatch.status, 200);

    // Post-attempt event allowed (201), post-attempt step rejected (409).
    const postEvent = await httpJson(`${apiBase}/api/v1/mvp/execution_events`, {
      method: 'POST',
      body: JSON.stringify({
        attempt_id: flowMatch.attemptId,
        event_key: 'post-queued',
        event_type: 'comparison.queued',
        safe_metadata: { comparisonRunId: flowMatch.cmpId },
      }),
    });
    assert.equal(postEvent.status, 201);
    const blockedStep = await httpJson(`${apiBase}/api/v1/mvp/step_results`, {
      method: 'POST',
      body: JSON.stringify({
        attempt_id: flowMatch.attemptId,
        sequence_no: 2,
        name: 'Too late',
        status: 'passed',
      }),
    });
    assert.equal(blockedStep.status, 409);

    // Truthful live in-flight status: passed + queued/waiting while batch is running.
    const inflight = await httpJson(
      `${apiBase}/api/v1/reports/attempts/${flowMatch.attemptId}`,
    );
    assert.equal(inflight.status, 200);
    assert.equal(inflight.json.automationStatus, 'passed');
    assert.equal(inflight.json.batch.status, 'running');
    assert.ok(
      ['queued', 'waiting'].includes(
        inflight.json.comparisons[0].comparisonStatus,
      ),
    );

    // Publish matching PDF and wait for worker completion.
    await publishAtomic(sourceDir, docMatch, goldenBytes);
    await waitFor(async () => {
      const r = await httpJson(
        `${apiBase}/api/v1/reports/attempts/${flowMatch.attemptId}`,
      );
      return r.json?.comparisons?.[0]?.comparisonStatus === 'completed';
    }, 'match comparison completion');

    const matchDetail = await httpJson(
      `${apiBase}/api/v1/reports/attempts/${flowMatch.attemptId}`,
    );
    assert.equal(matchDetail.json.automationStatus, 'passed');
    assert.equal(matchDetail.json.batch.status, 'running');
    assert.equal(matchDetail.json.comparisons[0].comparisonVerdict, 'match');

    // Verify evidence download headers & SHA-256 integrity.
    const pdfEv = matchDetail.json.evidence.find((e) => e.kind === 'pdf');
    assert.ok(pdfEv);
    const dlRes = await fetch(`${apiBase}${pdfEv.downloadUrl}`);
    assert.equal(dlRes.status, 200);
    assert.equal(dlRes.headers.get('cache-control'), 'no-store');
    assert.equal(dlRes.headers.get('x-content-type-options'), 'nosniff');
    const dlBytes = Buffer.from(await dlRes.arrayBuffer());
    assert.equal(sha256(dlBytes), pdfEv.sha256);

    // 7. Scenario B: Mismatch + retry attempt + findings pagination + matchRate 0.5.
    const docMismatch = `rel_mismatch_${suffix}`;
    const flowMismatch = await createScenarioFlow({
      execId: 'exec-mismatch',
      exampleKey: 'row-ny',
      docId: docMismatch,
    });
    await httpJson(
      `${apiBase}/api/v1/mvp/scenario_attempts/${flowMismatch.attemptId}/finish`,
      { method: 'POST', body: JSON.stringify({ status: 'passed' }) },
    );
    await publishAtomic(
      sourceDir,
      docMismatch,
      buildPdf('IntelliDocQE Golden Policy 999'),
    );

    // 8. Scenario C: Corrupt PDF -> failed.
    const docCorrupt = `rel_corrupt_${suffix}`;
    const flowCorrupt = await createScenarioFlow({
      execId: 'exec-corrupt',
      exampleKey: 'row-tx',
      docId: docCorrupt,
    });
    await httpJson(
      `${apiBase}/api/v1/mvp/scenario_attempts/${flowCorrupt.attemptId}/finish`,
      { method: 'POST', body: JSON.stringify({ status: 'passed' }) },
    );
    await publishAtomic(sourceDir, docCorrupt, Buffer.from('not-a-pdf'));

    // 9. Scenario D: Retry attempt on same ScenarioRun (attempt_number: 2).
    const docRetry = `rel_retry_${suffix}`;
    const flowRetry = await createScenarioFlow({
      existingRunId: flowMismatch.scenarioRunId,
      attemptNumber: 2,
      docId: docRetry,
    });
    await publishAtomic(sourceDir, docRetry, goldenBytes);

    // 10. Scenario E: Missing PDF -> timed_out (short 10s deadline).
    const docMissing = `rel_missing_${suffix}`;
    const flowMissing = await createScenarioFlow({
      execId: 'exec-missing',
      exampleKey: 'row-fl',
      docId: docMissing,
      timeoutSeconds: 10,
    });
    await httpJson(
      `${apiBase}/api/v1/mvp/scenario_attempts/${flowMissing.attemptId}/finish`,
      { method: 'POST', body: JSON.stringify({ status: 'passed' }) },
    );

    await waitFor(async () => {
      const [m, c, r, t] = await Promise.all([
        httpJson(`${apiBase}/api/v1/comparison-runs/${flowMismatch.cmpId}`),
        httpJson(`${apiBase}/api/v1/comparison-runs/${flowCorrupt.cmpId}`),
        httpJson(`${apiBase}/api/v1/comparison-runs/${flowRetry.cmpId}`),
        httpJson(`${apiBase}/api/v1/comparison-runs/${flowMissing.cmpId}`),
      ]);
      return (
        m.json?.status === 'completed' &&
        c.json?.status === 'failed' &&
        r.json?.status === 'completed' &&
        t.json?.status === 'timed_out'
      );
    }, 'parallel mismatch, corrupt, retry, and timeout runs');

    const cmpDetail = await httpJson(
      `${apiBase}/api/v1/reports/comparisons/${flowMismatch.cmpId}?severity=error&limit=10&offset=0`,
    );
    assert.equal(cmpDetail.status, 200);
    assert.equal(cmpDetail.json.comparisonVerdict, 'mismatch');
    assert.ok(cmpDetail.json.findingsTotal >= 1);

    // Explicit contract assertions for corrupt PDF and missing PDF timeout (regression guard for attempt_count reset).
    const corruptDetail = await httpJson(
      `${apiBase}/api/v1/reports/attempts/${flowCorrupt.attemptId}`,
    );
    assert.equal(corruptDetail.status, 200);
    assert.equal(corruptDetail.json.automationStatus, 'passed');
    assert.equal(corruptDetail.json.comparisons[0].comparisonStatus, 'failed');
    assert.equal(corruptDetail.json.comparisons[0].failureCode, 'INVALID_PDF');
    assert.equal(corruptDetail.json.documentRequests[0].status, 'failed');

    const missingDetail = await httpJson(
      `${apiBase}/api/v1/reports/attempts/${flowMissing.attemptId}`,
    );
    assert.equal(missingDetail.status, 200);
    assert.equal(missingDetail.json.automationStatus, 'passed');
    assert.equal(
      missingDetail.json.comparisons[0].comparisonStatus,
      'timed_out',
    );
    assert.equal(missingDetail.json.documentRequests[0].status, 'timed_out');

    const pollCheckDb = new pg.Client({ connectionString: e2eUrl });
    await pollCheckDb.connect();
    try {
      const pollRes = await pollCheckDb.query(
        `SELECT poll_attempts, attempt_count FROM intellidocqe.comparison_runs WHERE id = $1`,
        [flowMissing.cmpId],
      );
      assert.ok(
        pollRes.rows[0].poll_attempts > 10,
        `expected > 10 polls before timeout, got ${pollRes.rows[0].poll_attempts}`,
      );
      assert.equal(pollRes.rows[0].attempt_count, 1);
    } finally {
      await pollCheckDb.end();
    }

    const summary = await httpJson(
      `${apiBase}/api/v1/reports/projects/${projectId}/summary?environment=staging`,
    );
    assert.equal(summary.status, 200);
    assert.equal(summary.json.comparison.match, 2);
    assert.equal(summary.json.comparison.mismatch, 1);
    assert.equal(summary.json.comparison.failed, 1);
    assert.equal(summary.json.comparison.timedOut, 1);
    assert.equal(summary.json.comparison.matchRate, 0.6667);

    // 11. Worker crash recovery: SIGKILL worker-1 mid-lease, start worker-2, verify stale recovery.
    const docCrash = `rel_crash_${suffix}`;
    const flowCrash = await createScenarioFlow({
      execId: 'exec-crash',
      exampleKey: 'row-wa',
      docId: docCrash,
    });
    const crashDb = new pg.Client({ connectionString: e2eUrl });
    await crashDb.connect();
    try {
      await waitFor(async () => {
        const res = await crashDb.query(
          `SELECT lease_owner FROM intellidocqe.comparison_runs WHERE id = $1`,
          [flowCrash.cmpId],
        );
        return res.rows[0]?.lease_owner !== null;
      }, 'worker-1 claiming crash-test run');
    } finally {
      await crashDb.end();
    }
    workerProc.child.kill('SIGKILL');
    await workerProc.exitPromise;

    await publishAtomic(sourceDir, docCrash, goldenBytes);
    worker2Proc = spawnService(
      'apps/worker/dist/index.js',
      {
        ...process.env,
        NODE_ENV: 'test',
        LOG_LEVEL: 'info',
        DATABASE_URL: e2eUrl,
        LOCAL_DOCUMENT_DIR: sourceDir,
        ARTIFACT_STORAGE_DIR: artifactDir,
        WORKER_ID: 'worker-recovery',
        WORKER_CONCURRENCY: '1',
        WORKER_POLL_INTERVAL_MS: '100',
        WORKER_MAX_POLL_BACKOFF_MS: '200',
        WORKER_LEASE_SECONDS: '5',
        SHUTDOWN_TIMEOUT_MS: '10000',
      },
      'worker-recovery',
    );
    await waitFor(async () => {
      const r = await httpJson(
        `${apiBase}/api/v1/comparison-runs/${flowCrash.cmpId}`,
      );
      return r.json?.status === 'completed' && r.json?.verdict === 'match';
    }, 'worker-recovery completing stale-leased run');
    const crashCmpDetail = await httpJson(
      `${apiBase}/api/v1/reports/comparisons/${flowCrash.cmpId}`,
    );
    assert.equal(crashCmpDetail.status, 200);
    assert.equal(crashCmpDetail.json.findingsTotal, 0);
    assert.equal(
      new Set(crashCmpDetail.json.evidence.map((e) => e.id)).size,
      crashCmpDetail.json.evidence.length,
    );
    const batchCheck = await httpJson(
      `${apiBase}/api/v1/mvp/execution_batches/${batch.json.id}`,
    );
    assert.equal(batchCheck.status, 200);
    assert.equal(batchCheck.json.status, 'running');
    console.log(
      '[release-test] Worker SIGKILL + stale lease recovery confirmed',
    );

    // 12. Orphan artifact cleanup CLI drill.
    const orphanBytes = buildPdf('Unreferenced orphan file');
    const orphanStored = await storage.putPdf(orphanBytes);
    const shardDir = join(artifactDir, 'ab');
    await mkdir(shardDir, { recursive: true });
    const staleTmp = join(
      shardDir,
      `${'a'.repeat(64)}.pdf.${randomUUID()}.tmp`,
    );
    await writeFile(staleTmp, 'partial');
    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000);
    await utimes(staleTmp, twoHoursAgo, twoHoursAgo);

    const { stdout: cleanupOut } = await execFileAsync(
      process.execPath,
      ['scripts/cleanup-orphans.mjs'],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          DATABASE_URL: e2eUrl,
          ARTIFACT_STORAGE_DIR: artifactDir,
          ORPHAN_MAX_TEMP_AGE_MS: '3600000',
        },
      },
    );
    const cleanupReport = JSON.parse(cleanupOut);
    assert.equal(cleanupReport.removedOrphanCount, 1);
    assert.equal(cleanupReport.removedTempCount, 1);
    assert.equal(await storage.exists(orphanStored.storageKey), false);
    assert.equal(await storage.exists(goldenStorageKey), true);
    console.log('[release-test] Orphan cleanup script verified');

    // 13. Graceful SIGTERM shutdown check on API and replacement worker.
    const workerExit = await worker2Proc.stopGracefully();
    worker2Proc = undefined;
    assert.equal(
      workerExit.code,
      0,
      'worker-recovery should exit 0 on SIGTERM',
    );
    const apiExit = await apiProc.stopGracefully();
    apiProc = undefined;
    assert.equal(apiExit.code, 0, 'api should exit 0 on SIGTERM');
    console.log(
      '[release-test] Graceful SIGTERM shutdown confirmed (exit code 0)',
    );
    console.log('[release-test] ALL E2E RELEASE CHECKS PASSED');
  } catch (error) {
    if (apiProc) console.error('--- API output ---\n', apiProc.getOutput());
    if (workerProc)
      console.error('--- worker-1 output ---\n', workerProc.getOutput());
    if (worker2Proc)
      console.error('--- worker-2 output ---\n', worker2Proc.getOutput());
    throw error;
  } finally {
    if (worker2Proc) await worker2Proc.stopGracefully();
    if (workerProc) await workerProc.stopGracefully();
    if (apiProc) await apiProc.stopGracefully();
    await adminClient.query(`DROP DATABASE IF EXISTS "${e2eDbName}"`);
    await adminClient.end();
    await rm(sourceDir, { recursive: true, force: true });
    await rm(artifactDir, { recursive: true, force: true });
  }
}

await main();

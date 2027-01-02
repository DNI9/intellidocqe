import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import type {
  AttemptDetail,
  ComparisonDetail,
  ProjectSummary,
  ReportingStore,
  ScenarioHistoryItem,
} from '@intellidocqe/application';
import { createLocalArtifactStorage } from '@intellidocqe/artifact-storage';
import { loadApiConfig } from '@intellidocqe/config';
import { createLogger } from '@intellidocqe/observability';
import type { MvpStore } from '@intellidocqe/persistence';
import { createApp } from '../src/app.js';

const servers: ReturnType<typeof createServer>[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

const projectId = '11111111-1111-4111-8111-111111111111';
const attemptId = '22222222-2222-4222-8222-222222222222';
const runId = '33333333-3333-4333-8333-333333333333';
const evidenceId = '44444444-4444-4444-8444-444444444444';
const artifactId = '55555555-5555-4555-8555-555555555555';
const batchId = '66666666-6666-4666-8666-666666666666';
const scenarioRunId = '77777777-7777-4777-8777-777777777777';
const testCaseId = '88888888-8888-4888-8888-888888888888';
const nodeId = '99999999-9999-4999-8999-999999999999';
const now = new Date('2026-12-31T10:00:00.000Z');

function makeReports(overrides: Partial<ReportingStore> = {}): ReportingStore {
  return {
    getProjectSummary: vi.fn(async () => null),
    listHistory: vi.fn(async () => ({ items: [], nextCursor: null })),
    getAttemptDetail: vi.fn(async () => null),
    listAttemptEvents: vi.fn(async () => null),
    listProjectEvents: vi.fn(async () => null),
    getComparisonDetail: vi.fn(async () => null),
    ...overrides,
  };
}

function makeMvp(overrides: Partial<MvpStore> = {}): MvpStore {
  return {
    getProjectTree: vi.fn(async () => []),
    resolveTag: vi.fn(async () => null),
    create: vi.fn(async (_r, id, fields) => ({ id, ...fields })),
    createOrReuse: vi.fn(async (_r, id, fields) => ({
      row: { id, ...fields },
      reused: false,
    })),
    get: vi.fn(async () => null),
    list: vi.fn(async () => []),
    listPage: vi.fn(async () => ({ items: [], nextCursor: null })),
    archive: vi.fn(async () => null),
    ownerExists: vi.fn(async () => true),
    getEvidenceArtifact: vi.fn(async () => null),
    hasArtifactByKey: vi.fn(async () => false),
    listReferencedArtifactKeys: vi.fn(async () => new Set<string>()),
    registerArtifactAndEvidence: vi.fn(async (input) => ({
      link: { id: input.evidenceId, kind: input.kind },
      reused: false,
    })),
    finishBatch: vi.fn(async () => ({ outcome: 'not_found' as const })),
    finishAttempt: vi.fn(async () => ({ outcome: 'not_found' as const })),
    transitionDocumentRequest: vi.fn(async () => ({
      outcome: 'not_found' as const,
    })),
    ...overrides,
  };
}

async function start(
  reports: ReportingStore,
  options: {
    host?: string;
    env?: string;
    mvp?: MvpStore;
    storage?: ReturnType<typeof createLocalArtifactStorage>;
  } = {},
) {
  const config = loadApiConfig({
    NODE_ENV: options.env ?? 'test',
    HOST: options.host ?? '127.0.0.1',
  });
  const server = createServer(
    createApp(config, createLogger('test', 'silent'), {
      mvp: options.mvp,
      storage: options.storage,
      reports,
    }),
  );
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  return `http://127.0.0.1:${address.port}/api/v1/reports`;
}

it('restricts reporting routes to non-production loopback mode', async () => {
  const summary: ProjectSummary = {
    projectId,
    projectKey: 'DEMO',
    name: 'Demo',
    testCaseCount: 0,
    automation: {
      totalAttempts: 0,
      running: 0,
      passed: 0,
      failed: 0,
      blocked: 0,
      skipped: 0,
    },
    comparison: {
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
    },
    nodes: [],
  };
  const reports = makeReports({
    getProjectSummary: vi.fn(async () => summary),
  });

  expect(
    (await fetch(`${await start(reports)}/projects/${projectId}/summary`))
      .status,
  ).toBe(200);
  expect(
    (
      await fetch(
        `${await start(reports, { host: '0.0.0.0' })}/projects/${projectId}/summary`,
      )
    ).status,
  ).toBe(404);
  expect(
    (
      await fetch(
        `${await start(reports, { env: 'production' })}/projects/${projectId}/summary`,
      )
    ).status,
  ).toBe(404);
});

it('rejects invalid UUIDs, cursors, and date ranges with 400 and missing rows with 404', async () => {
  const base = await start(makeReports());

  expect((await fetch(`${base}/projects/not-a-uuid/summary`)).status).toBe(400);
  expect(
    (
      await fetch(
        `${base}/projects/${projectId}/summary?from=2026-12-31T00:00:00.000Z&to=2026-12-01T00:00:00.000Z`,
      )
    ).status,
  ).toBe(400);
  expect((await fetch(`${base}/projects/${projectId}/summary`)).status).toBe(
    404,
  );
  expect(
    (await fetch(`${base}/projects/${projectId}/history?cursor=bad!`)).status,
  ).toBe(400);
  expect((await fetch(`${base}/attempts/not-a-uuid`)).status).toBe(400);
  expect((await fetch(`${base}/attempts/${attemptId}`)).status).toBe(404);
  expect((await fetch(`${base}/attempts/${attemptId}/events`)).status).toBe(
    404,
  );
  expect(
    (await fetch(`${base}/attempts/${attemptId}/events?cursor=bad!`)).status,
  ).toBe(400);
  expect((await fetch(`${base}/comparisons/not-a-uuid`)).status).toBe(400);
  expect((await fetch(`${base}/comparisons/${runId}`)).status).toBe(404);
});

it('exposes unmerged automation and comparison statuses and serializes bigint fields', async () => {
  const historyItem: ScenarioHistoryItem = {
    attemptId,
    attemptNumber: 1,
    scenarioRunId,
    batchId,
    environment: 'qa',
    batchStatus: 'running',
    testCaseId,
    caseKey: 'TC-1',
    testCaseName: 'Policy PDF',
    nodeId,
    exampleKey: 'default',
    tags: ['@pdf'],
    automationStatus: 'passed',
    startedAt: now,
    finishedAt: now,
    durationMs: 420n,
    comparisons: [
      {
        id: runId,
        documentRequestId: null,
        comparisonStatus: 'completed',
        comparisonVerdict: 'mismatch',
        failureCode: null,
        createdAt: now,
        finishedAt: now,
      },
    ],
  };

  const attemptDetail: AttemptDetail = {
    attemptId,
    attemptNumber: 1,
    automationStatus: 'passed',
    startedAt: now,
    finishedAt: now,
    durationMs: 420n,
    dataVersion: null,
    batch: {
      id: batchId,
      externalRunId: 'ext-1',
      framework: 'generic-http',
      environment: 'qa',
      gitCommit: null,
      ciId: null,
      status: 'running',
      startedAt: now,
      finishedAt: null,
    },
    scenarioRun: {
      id: scenarioRunId,
      exampleKey: 'default',
      externalExecutionId: 'exec-1',
      tags: ['@pdf'],
    },
    project: { id: projectId, projectKey: 'DEMO', name: 'Demo' },
    testCase: { id: testCaseId, caseKey: 'TC-1', name: 'Policy PDF', nodeId },
    nodePath: [],
    steps: [
      {
        id: evidenceId,
        sequenceNo: 1,
        name: 'Queue document comparison',
        status: 'passed',
        durationMs: 15n,
        errorMessage: null,
      },
    ],
    documentRequests: [],
    comparisons: [
      {
        id: runId,
        documentRequestId: null,
        comparisonStatus: 'completed',
        comparisonVerdict: 'mismatch',
        failureCode: null,
        createdAt: now,
        finishedAt: now,
        summary: { mismatchCount: 1 },
        findingsCount: 1,
      },
    ],
    evidence: [
      {
        id: evidenceId,
        artifactId,
        kind: 'report',
        storageKey: 'aa/bb.json',
        sha256: 'a'.repeat(64),
        sizeBytes: 128n,
        createdAt: now,
        downloadUrl: `/api/v1/reports/evidence/${evidenceId}/download`,
      },
    ],
  };

  const comparisonDetail: ComparisonDetail = {
    id: runId,
    baselineVersionId: projectId,
    scenarioAttemptId: attemptId,
    documentRequestId: null,
    sourceType: 'local',
    sourceReference: 'doc-1',
    settings: { ignoreWhitespace: false },
    comparisonStatus: 'completed',
    comparisonVerdict: 'mismatch',
    failureCode: null,
    summary: { mismatchCount: 1 },
    generatedArtifactId: null,
    reportArtifactId: artifactId,
    deadlineAt: now,
    createdAt: now,
    finishedAt: now,
    findingsTotal: 1,
    findings: [
      {
        sequenceNo: 1,
        pageNo: 1,
        category: 'text_mismatch',
        severity: 'error',
        summary: 'Expected "100", got "200"',
        details: {},
      },
    ],
    evidence: attemptDetail.evidence,
  };

  const base = await start(
    makeReports({
      listHistory: vi.fn(async () => ({
        items: [historyItem],
        nextCursor: null,
      })),
      getAttemptDetail: vi.fn(async () => attemptDetail),
      getComparisonDetail: vi.fn(async () => comparisonDetail),
    }),
  );

  const histRes = await fetch(`${base}/projects/${projectId}/history`);
  expect(histRes.status).toBe(200);
  const histJson = (await histRes.json()) as {
    items: Array<Record<string, unknown>>;
  };
  expect(histJson.items[0]?.['automationStatus']).toBe('passed');
  expect(histJson.items[0]?.['batchStatus']).toBe('running');
  expect(histJson.items[0]?.['durationMs']).toBe('420');
  expect(
    (histJson.items[0]?.['comparisons'] as Array<Record<string, unknown>>)[0]?.[
      'comparisonVerdict'
    ],
  ).toBe('mismatch');

  const attRes = await fetch(`${base}/attempts/${attemptId}`);
  expect(attRes.status).toBe(200);
  const attJson = (await attRes.json()) as Record<string, unknown>;
  expect(attJson['automationStatus']).toBe('passed');
  expect(attJson['durationMs']).toBe('420');
  expect(
    (attJson['evidence'] as Array<Record<string, unknown>>)[0]?.['sizeBytes'],
  ).toBe('128');

  const cmpRes = await fetch(`${base}/comparisons/${runId}?severity=error`);
  expect(cmpRes.status).toBe(200);
  const cmpJson = (await cmpRes.json()) as Record<string, unknown>;
  expect(cmpJson['comparisonStatus']).toBe('completed');
  expect(cmpJson['comparisonVerdict']).toBe('mismatch');
  expect(
    (cmpJson['evidence'] as Array<Record<string, unknown>>)[0]?.['sizeBytes'],
  ).toBe('128');
});

it('serves evidence downloads with hardened headers', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'iqe-rep-art-'));
  dirs.push(dir);
  const storage = createLocalArtifactStorage(dir);
  const reportBytes = Buffer.from('{"ok":true}');
  const stored = await storage.put('report', reportBytes);
  const mvp = makeMvp({
    getEvidenceArtifact: vi.fn(async () => ({
      ...stored,
      kind: 'report' as const,
    })),
  });
  const base = await start(makeReports(), { mvp, storage });
  const res = await fetch(`${base}/evidence/${evidenceId}/download`);
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toBe(
    'application/json; charset=utf-8',
  );
  expect(res.headers.get('cache-control')).toBe('no-store');
  expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  expect(Buffer.from(await res.arrayBuffer()).equals(reportBytes)).toBe(true);
});

it('returns 404 before opening SSE streams when project or attempt is missing', async () => {
  const base = await start(makeReports());
  const missingProject = await fetch(`${base}/projects/${projectId}/stream`);
  expect(missingProject.status).toBe(404);
  expect(await missingProject.json()).toEqual({ code: 'NOT_FOUND' });

  const missingAttempt = await fetch(`${base}/attempts/${attemptId}/stream`);
  expect(missingAttempt.status).toBe(404);
  expect(await missingAttempt.json()).toEqual({ code: 'NOT_FOUND' });
});

it('streams SSE snapshot events and stays healthy after abrupt client disconnect', async () => {
  const summary: ProjectSummary = {
    projectId,
    projectKey: 'DEMO',
    name: 'Demo',
    testCaseCount: 1,
    automation: {
      totalAttempts: 1,
      running: 0,
      passed: 1,
      failed: 0,
      blocked: 0,
      skipped: 0,
    },
    comparison: {
      totalComparisons: 1,
      queued: 0,
      waiting: 0,
      running: 0,
      completed: 1,
      failed: 0,
      timedOut: 0,
      match: 1,
      mismatch: 0,
      matchRate: 1,
    },
    nodes: [],
  };
  const reports = makeReports({
    getProjectSummary: vi.fn(async () => summary),
    listProjectEvents: vi.fn(async () => ({ items: [], nextCursor: null })),
  });
  const base = await start(reports);

  const controller = new AbortController();
  const res = await fetch(`${base}/projects/${projectId}/stream`, {
    signal: controller.signal,
  });
  expect(res.status).toBe(200);
  expect(res.headers.get('content-type')).toContain('text/event-stream');
  const reader = res.body?.getReader();
  expect(reader).toBeDefined();
  const first = await reader!.read();
  const chunk = Buffer.from(first.value ?? []).toString('utf8');
  expect(chunk).toContain('event: snapshot');
  expect(chunk).toContain('"projectKey":"DEMO"');
  controller.abort();

  // Subsequent request must still succeed cleanly with no leaked/crashed handler.
  const followUp = await fetch(`${base}/projects/${projectId}/summary`);
  expect(followUp.status).toBe(200);
});

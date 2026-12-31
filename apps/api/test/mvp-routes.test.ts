import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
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
const requestId = '33333333-3333-4333-8333-333333333333';
const evidenceId = '44444444-4444-4444-8444-444444444444';

function makeStore(overrides: Partial<MvpStore> = {}): MvpStore {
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
  store: MvpStore,
  options: {
    host?: string;
    env?: string;
    storage?: ReturnType<typeof createLocalArtifactStorage>;
  } = {},
) {
  const config = loadApiConfig({
    NODE_ENV: options.env ?? 'test',
    HOST: options.host ?? '127.0.0.1',
  });
  const server = createServer(
    createApp(
      config,
      createLogger('test', 'silent'),
      undefined,
      undefined,
      store,
      options.storage,
    ),
  );
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  return `http://127.0.0.1:${address.port}/api/v1/mvp`;
}

it('restricts MVP routes to non-production loopback mode', async () => {
  const store = makeStore();
  expect((await fetch(`${await start(store)}/projects`)).status).toBe(200);
  expect(
    (await fetch(`${await start(store, { host: '0.0.0.0' })}/projects`)).status,
  ).toBe(404);
  expect(
    (await fetch(`${await start(store, { env: 'production' })}/projects`))
      .status,
  ).toBe(404);
});

it('serves Phase 1 tree and tag resolution and Phase 2 history pagination', async () => {
  const store = makeStore({
    getProjectTree: vi.fn(async (id) =>
      id === projectId
        ? [
            {
              id: '55555555-5555-4555-8555-555555555555',
              projectId,
              parentId: null,
              nodeKey: 'PNC',
              name: 'P&C',
              archivedAt: null,
              nodeType: {
                id: '66666666-6666-4666-8666-666666666666',
                typeKey: 'lob',
                label: 'LOB',
                depth: 1,
              },
              children: [],
            },
          ]
        : null,
    ),
    resolveTag: vi.fn(async ({ tag }) =>
      tag === '@qe_case_1'
        ? {
            bindingId: '77777777-7777-4777-8777-777777777777',
            framework: 'cucumber',
            repository: 'qa-repo',
            scenarioKey: 'nb.feature:10',
            tag,
            testCase: {
              id: '88888888-8888-4888-8888-888888888888',
              projectId,
              nodeId: '55555555-5555-4555-8555-555555555555',
              caseKey: 'TC-1',
              name: 'Policy schedule',
              archivedAt: null,
            },
            project: {
              id: projectId,
              projectKey: 'PRJ1',
              name: 'Insurance',
              archivedAt: null,
            },
            nodePath: [
              {
                id: '55555555-5555-4555-8555-555555555555',
                nodeKey: 'PNC',
                name: 'P&C',
                typeKey: 'lob',
                depth: 1,
              },
            ],
          }
        : null,
    ),
  });
  const base = await start(store);
  const tree = await fetch(`${base}/projects/${projectId}/tree`);
  expect(tree.status).toBe(200);
  expect(await tree.json()).toMatchObject({
    projectId,
    nodes: [expect.objectContaining({ nodeKey: 'PNC' })],
  });
  expect((await fetch(`${base}/projects/${attemptId}/tree`)).status).toBe(404);
  expect(
    (
      await fetch(
        `${base}/automation-bindings/resolve?framework=cucumber&repository=qa-repo&tag=@qe_case_1`,
      )
    ).status,
  ).toBe(200);
  expect(
    (
      await fetch(
        `${base}/automation-bindings/resolve?framework=cucumber&repository=qa-repo&tag=@missing`,
      )
    ).status,
  ).toBe(404);
  expect(
    (await fetch(`${base}/history/execution_batches?limit=10`)).status,
  ).toBe(200);
  expect(
    (await fetch(`${base}/history/execution_batches?cursor=invalid`)).status,
  ).toBe(400);
});

it('unwraps Drizzle wrapped PostgreSQL error codes and distinguishes 404 vs 409 on finish', async () => {
  const store = makeStore({
    createOrReuse: vi.fn(async (_resource, _id, fields) => {
      const name = String(fields['name']);
      const cause = Object.assign(new Error('pg error'), {
        code:
          name === 'dup' ? '23505' : name === 'closed' ? '409_STATE' : '23503',
      });
      throw Object.assign(new Error('DrizzleQueryError'), { cause });
    }),
    finishAttempt: vi.fn(async (id) =>
      id === attemptId
        ? { outcome: 'conflict' as const }
        : { outcome: 'not_found' as const },
    ),
    transitionDocumentRequest: vi.fn(async (id) =>
      id === requestId
        ? { outcome: 'updated' as const, row: { id, status: 'ready' } }
        : { outcome: 'not_found' as const },
    ),
  });
  const base = await start(store);
  const headers = { 'content-type': 'application/json' };
  expect(
    (
      await fetch(`${base}/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ project_key: 'P1', name: 'dup' }),
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await fetch(`${base}/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ project_key: 'P1', name: 'closed' }),
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await fetch(`${base}/projects`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ project_key: 'P1', name: 'fk' }),
      })
    ).status,
  ).toBe(422);
  expect(
    (
      await fetch(`${base}/scenario_attempts/${attemptId}/finish`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ status: 'passed' }),
      })
    ).status,
  ).toBe(409);
  expect(
    (
      await fetch(`${base}/scenario_attempts/${requestId}/finish`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ status: 'passed' }),
      })
    ).status,
  ).toBe(404);
  expect(
    (
      await fetch(`${base}/document_requests/${requestId}/finish`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ status: 'ready' }),
      })
    ).status,
  ).toBe(200);
});

it('handles multi-owner evidence upload/download, idempotent reuse and orphan cleanup on DB failure', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'iqe-api-art-'));
  dirs.push(dir);
  const storage = createLocalArtifactStorage(dir);
  let storedReportKey = '';
  let callCount = 0;

  const store = makeStore({
    ownerExists: vi.fn(async (owner) => owner.attemptId !== requestId),
    registerArtifactAndEvidence: vi.fn(async (input) => {
      callCount += 1;
      if (input.kind === 'log') {
        throw new Error('db failure');
      }
      if (input.kind === 'report') {
        storedReportKey = input.storageKey;
      }
      return {
        link: { id: evidenceId, kind: input.kind },
        reused: callCount === 2,
      };
    }),
    getEvidenceArtifact: vi.fn(async (id) => {
      if (id !== evidenceId) return null;
      const bytes = Buffer.from('{"ok":true}');
      const artifact = await storage.put('report', bytes);
      return { ...artifact, kind: 'report' as const };
    }),
  });
  const base = await start(store, { storage });

  // Missing owner -> 404 without writing orphan file.
  const missingOwner = await fetch(`${base}/evidence-upload/${requestId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/pdf' },
    body: Buffer.from('%PDF-1.4\nmissing-owner'),
  });
  expect(missingOwner.status).toBe(404);
  const orphanCheck = await storage.cleanupOrphans({
    referencedKeys: new Set(),
  });
  expect(orphanCheck.removedOrphanFiles).toEqual([]);

  // Multi-owner report upload -> 201, retry -> 200.
  const reportBytes = Buffer.from('{"ok":true}');
  const first = await fetch(
    `${base}/evidence-upload/document-request/${requestId}?kind=report`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: reportBytes,
    },
  );
  expect(first.status).toBe(201);
  const second = await fetch(
    `${base}/evidence-upload/document-request/${requestId}?kind=report`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: reportBytes,
    },
  );
  expect(second.status).toBe(200);
  expect(await storage.exists(storedReportKey)).toBe(true);

  // Download returns proper JSON Content-Type.
  const downloaded = await fetch(`${base}/evidence-download/${evidenceId}`);
  expect(downloaded.status).toBe(200);
  expect(downloaded.headers.get('content-type')).toMatch('application/json');
  expect(await downloaded.text()).toBe('{"ok":true}');

  // DB failure after write cleans up newly created unreferenced artifact.
  const failed = await fetch(`${base}/evidence-upload/${attemptId}?kind=log`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: Buffer.from('unique log payload'),
  });
  expect(failed.status).toBe(422);
  const afterFailure = await storage.cleanupOrphans({
    referencedKeys: new Set([storedReportKey]),
  });
  expect(afterFailure.removedOrphanFiles).toEqual([]);
});

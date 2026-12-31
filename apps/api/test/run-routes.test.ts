import { createServer } from 'node:http';
import { once } from 'node:events';
import { afterEach, expect, it } from 'vitest';
import { loadApiConfig } from '@intellidocqe/config';
import { createLogger } from '@intellidocqe/observability';
import {
  RunError,
  type RunService,
  type StoredRun,
} from '@intellidocqe/application';
import { createApp } from '../src/app.js';

const id = '22222222-2222-4222-8222-222222222222';
const baselineVersionId = '11111111-1111-4111-8111-111111111111';
const now = new Date('2026-12-13T00:00:00Z');
const run: StoredRun = {
  id,
  baselineVersionId,
  sourceType: 'local',
  sourceReference: 'invoice-001',
  settings: { ignoreWhitespace: false },
  deadlineAt: new Date(now.getTime() + 300000),
  status: 'queued',
  verdict: null,
  nextPollAt: null,
  pollAttempts: 0,
  generatedArtifactId: null,
  reportArtifactId: null,
  summary: null,
  failureCode: null,
  createdAt: now,
  finishedAt: null,
  idempotencyKey: null,
  requestHash: null,
  scenarioAttemptId: null,
  documentRequestId: null,
};
const service: RunService = {
  async submit(input) {
    if (input.documentRequestId && !input.scenarioAttemptId) {
      throw new RunError('INVALID_LINK');
    }
    return {
      run: {
        ...run,
        scenarioAttemptId: input.scenarioAttemptId ?? null,
        documentRequestId: input.documentRequestId ?? null,
      },
      reused: false,
    };
  },
  async get() {
    return run;
  },
  async list() {
    return { items: [run], nextCursor: null };
  },
};
const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
async function start(host = '127.0.0.1', environment = 'test') {
  const config = loadApiConfig({ NODE_ENV: environment, HOST: host });
  const server = createServer(
    createApp(config, createLogger('test', 'silent'), undefined, service),
  );
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Missing address');
  return `http://127.0.0.1:${address.port}/api/v1/comparison-runs`;
}
it('registers local routes without token, but not on public host or production', async () => {
  const local = await start();
  expect((await fetch(local)).status).toBe(200);
  expect((await fetch(await start('0.0.0.0'))).status).toBe(404);
  expect((await fetch(await start('127.0.0.1', 'production'))).status).toBe(
    404,
  );
});
it('validates requests, creates and lists runs', async () => {
  const url = await start();
  const headers = { 'content-type': 'application/json' };
  expect(
    (await fetch(url, { method: 'POST', headers, body: '{}' })).status,
  ).toBe(400);
  const body = {
    baselineVersionId,
    source: { type: 'local', documentId: 'invoice-001' },
    comparisonOptions: { ignoreWhitespace: false },
    timeoutSeconds: 300,
  };
  const created = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  expect(created.status).toBe(201);
  const createdJson: unknown = await created.json();
  expect(createdJson).toMatchObject({
    id,
    status: 'queued',
    scenarioAttemptId: null,
    documentRequestId: null,
  });
  expect(created.headers.get('location')).toBe(`/api/v1/comparison-runs/${id}`);
  const attemptId = '33333333-3333-4333-8333-333333333333';
  const requestId = '44444444-4444-4444-8444-444444444444';
  expect(
    (
      await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...body, documentRequestId: requestId }),
      })
    ).status,
  ).toBe(422);
  const linked = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...body,
      scenarioAttemptId: attemptId,
      documentRequestId: requestId,
    }),
  });
  expect(linked.status).toBe(201);
  expect(await linked.json()).toMatchObject({
    scenarioAttemptId: attemptId,
    documentRequestId: requestId,
  });
  expect((await fetch(`${url}/${id}`)).status).toBe(200);
  const page = await fetch(`${url}?status=queued&limit=10`);
  expect(page.status).toBe(200);
  const pageJson: unknown = await page.json();
  expect(pageJson).toMatchObject({ items: [expect.objectContaining({ id })] });
  expect((await fetch(`${url}?cursor=invalid`)).status).toBe(400);
  expect((await fetch(`${url}/invalid`)).status).toBe(400);
});

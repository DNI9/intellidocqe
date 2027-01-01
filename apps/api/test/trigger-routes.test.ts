import { once } from 'node:events';
import { createServer } from 'node:http';
import { afterEach, expect, it, vi } from 'vitest';
import { TriggerError, type TriggerService } from '@intellidocqe/application';
import { loadApiConfig } from '@intellidocqe/config';
import { createLogger } from '@intellidocqe/observability';
import { createApp } from '../src/app.js';

const servers: ReturnType<typeof createServer>[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const attemptId = '22222222-2222-4222-8222-222222222222';
const testCaseId = '88888888-8888-4888-8888-888888888888';

function makeResult(reused = false) {
  return {
    projectId: '00000000-0000-4000-8000-000000000000',
    reused,
    batchId: '11111111-1111-4111-8111-111111111111',
    scenarioRunId: '33333333-3333-4333-8333-333333333333',
    attemptId,
    documentRequestId: '44444444-4444-4444-8444-444444444444',
    comparisonRunId: '55555555-5555-4555-8555-555555555555',
    baselineVersionId: '66666666-6666-4666-8666-666666666666',
    sourceReference: 'doc-123',
    automationStatus: 'passed' as const,
    batchStatus: 'passed' as const,
    documentRequestStatus: 'pending' as const,
    comparisonStatus: 'queued' as const,
  };
}

async function start(
  triggers: TriggerService,
  opts?: { host?: string; env?: string },
) {
  const config = loadApiConfig({
    NODE_ENV: opts?.env ?? 'test',
    HOST: opts?.host ?? '127.0.0.1',
  });
  const server = createServer(
    createApp(config, createLogger('test', 'silent'), { triggers }),
  );
  servers.push(server);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('No address');
  return `http://127.0.0.1:${address.port}/api/v1/triggers`;
}

it('creates a triggered workflow (201), replays idempotently (200), and sets Location header', async () => {
  const trigger = vi
    .fn<TriggerService['trigger']>()
    .mockResolvedValueOnce(makeResult(false))
    .mockResolvedValueOnce(makeResult(true));
  const url = await start({ trigger });

  const body = {
    testCaseId,
    environment: 'qa',
    documentType: 'invoice',
    payload: { customer: 'Acme' },
  };
  const first = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'Idempotency-Key': 'trig-key-0001',
    },
    body: JSON.stringify(body),
  });
  expect(first.status).toBe(201);
  expect(first.headers.get('location')).toBe(
    `/api/v1/reports/attempts/${attemptId}`,
  );
  expect(await first.json()).toMatchObject({ attemptId, reused: false });
  expect(trigger).toHaveBeenCalledWith(
    expect.objectContaining({
      testCaseId,
      environment: 'qa',
      documentType: 'invoice',
      mode: 'trigger-and-fetch',
      automationStatus: 'passed',
      payload: { customer: 'Acme' },
    }),
    'trig-key-0001',
  );

  const replay = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'Idempotency-Key': 'trig-key-0001',
    },
    body: JSON.stringify(body),
  });
  expect(replay.status).toBe(200);
  expect(await replay.json()).toMatchObject({ attemptId, reused: true });
});

it('rejects invalid trigger bodies and bad Idempotency-Key with 400', async () => {
  const trigger = vi.fn<TriggerService['trigger']>();
  const url = await start({ trigger });

  const missingSelector = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ environment: 'qa', documentType: 'invoice' }),
  });
  expect(missingSelector.status).toBe(400);

  const badKey = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'Idempotency-Key': 'short',
    },
    body: JSON.stringify({
      testCaseId,
      environment: 'qa',
      documentType: 'invoice',
    }),
  });
  expect(badKey.status).toBe(400);
  expect(trigger).not.toHaveBeenCalled();
});

it('maps TriggerError codes to 404 and 409', async () => {
  const trigger = vi
    .fn<TriggerService['trigger']>()
    .mockRejectedValueOnce(
      new TriggerError('BASELINE_NOT_FOUND', 'No approved baseline found'),
    )
    .mockRejectedValueOnce(
      new TriggerError('BASELINE_AMBIGUOUS', 'Multiple active baselines match'),
    )
    .mockRejectedValueOnce(
      new TriggerError(
        'IDEMPOTENCY_CONFLICT',
        'Key reused with different body',
      ),
    );
  const url = await start({ trigger });
  const body = JSON.stringify({
    testCaseId,
    environment: 'qa',
    documentType: 'invoice',
  });

  const notFound = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  expect(notFound.status).toBe(404);
  expect(await notFound.json()).toMatchObject({ code: 'BASELINE_NOT_FOUND' });

  const ambiguous = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  expect(ambiguous.status).toBe(409);
  expect(await ambiguous.json()).toMatchObject({ code: 'BASELINE_AMBIGUOUS' });

  const conflict = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
  });
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
});

it('is not mounted outside loopback non-production mode', async () => {
  const trigger = vi.fn<TriggerService['trigger']>();
  const prodUrl = await start({ trigger }, { env: 'production' });
  const res = await fetch(prodUrl, { method: 'POST' });
  expect(res.status).toBe(404);
});

it('includes steps, tags, metadata, and closeBatch in hashTrigger', async () => {
  const { hashTrigger } = await import('../src/trigger-routes.js');
  const base = {
    testCaseId,
    environment: 'qa',
    documentType: 'invoice',
    mode: 'trigger-and-fetch' as const,
    ignoreWhitespace: false,
    timeoutSeconds: 60,
    automationStatus: 'passed' as const,
  };
  const hBase = hashTrigger(base);
  expect(
    hashTrigger({
      ...base,
      steps: [{ name: 'Step 1', status: 'passed' }],
    }),
  ).not.toBe(hBase);
  expect(hashTrigger({ ...base, tags: ['@smoke'] })).not.toBe(hBase);
  expect(hashTrigger({ ...base, closeBatch: false })).not.toBe(hBase);
  expect(hashTrigger({ ...base, gitCommit: 'abc1234' })).not.toBe(hBase);
});

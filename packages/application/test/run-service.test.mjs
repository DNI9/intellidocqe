import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRunService, RunError } from '../dist/index.js';

const baselineVersionId = '11111111-1111-4111-8111-111111111111';
const id = '22222222-2222-4222-8222-222222222222';
const request = {
  baselineVersionId,
  source: { type: 'local', documentId: 'invoice-001' },
  comparisonOptions: { ignoreWhitespace: false },
  timeoutSeconds: 300,
};
const now = new Date('2026-12-13T00:00:00Z');
const deps = { now: () => now, newId: () => id, hash: () => 'a'.repeat(64) };

test('creates queued request with pinned inputs and deadline', async () => {
  let received;
  const run = { id, requestHash: 'a'.repeat(64) };
  const store = {
    async create(input) {
      received = input;
      return { run, reused: false };
    },
    async get() {
      return run;
    },
    async list() {
      return { items: [run], nextCursor: null };
    },
  };
  const service = createRunService(store, deps);
  assert.equal((await service.submit(request, 'test-key-123')).run.id, id);
  assert.equal(received.deadlineAt.toISOString(), '2026-12-13T00:05:00.000Z');
  assert.deepEqual(received.settings, request.comparisonOptions);
  assert.equal(received.sourceReference, 'invoice-001');
  assert.equal((await service.get(id)).id, id);
  assert.equal((await service.list({ limit: 10 })).items.length, 1);
});

test('distinguishes missing baseline, conflicting retry and infrastructure failure', async () => {
  const missing = {
    async create() {
      return null;
    },
  };
  await assert.rejects(
    createRunService(missing, deps).submit(request, null),
    (error) => error instanceof RunError && error.code === 'BASELINE_NOT_FOUND',
  );
  const conflict = {
    async create() {
      return { run: { requestHash: 'b'.repeat(64) }, reused: true };
    },
  };
  await assert.rejects(
    createRunService(conflict, deps).submit(request, 'test-key-123'),
    (error) =>
      error instanceof RunError && error.code === 'IDEMPOTENCY_CONFLICT',
  );
  const failure = new Error('connection failed');
  const broken = {
    async create() {
      throw failure;
    },
  };
  await assert.rejects(
    createRunService(broken, deps).submit(request, null),
    (error) => error === failure,
  );
});

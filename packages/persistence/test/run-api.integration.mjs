import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { test } from 'node:test';
import { eq } from 'drizzle-orm';
import {
  createRepositories,
  createRunStore,
  openDatabase,
  readDatabaseUrl,
} from '../dist/index.js';
import {
  artifacts,
  baselines,
  baselineVersions,
  comparisonRuns,
} from '../dist/schema.js';

test('run store supports concurrent retries and cursor paging', async () => {
  const { database, close } = openDatabase(
    readDatabaseUrl(process.env.DATABASE_URL),
  );
  const artifactId = randomUUID();
  const baselineId = randomUUID();
  const baselineVersionId = randomUUID();
  const repo = createRunStore(database);
  const ids = [];
  const input = (overrides = {}) => ({
    id: randomUUID(),
    baselineVersionId,
    sourceType: 'local',
    sourceReference: 'invoice-001',
    settings: { ignoreWhitespace: false },
    deadlineAt: new Date(Date.now() + 300000),
    idempotencyKey: null,
    requestHash: null,
    ...overrides,
  });
  try {
    const fixtures = createRepositories(database);
    await fixtures.artifacts.register({
      id: artifactId,
      storageKey: `test/${artifactId}.pdf`,
      sha256: 'a'.repeat(64),
      sizeBytes: 40n,
    });
    await fixtures.baselines.create({
      id: baselineId,
      name: `Run ${baselineId}`,
    });
    await fixtures.baselines.addApprovedVersion({
      id: baselineVersionId,
      baselineId,
      version: 1,
      artifactId,
    });
    assert.equal(
      await repo.create(input({ baselineVersionId: randomUUID() })),
      null,
    );
    const key = `test_${randomUUID().replaceAll('-', '')}`;
    const requests = Array.from({ length: 6 }, () =>
      input({ idempotencyKey: key, requestHash: 'b'.repeat(64) }),
    );
    const results = await Promise.all(requests.map((r) => repo.create(r)));
    assert.equal(new Set(results.map((r) => r.run.id)).size, 1);
    assert.equal(results.filter((r) => !r.reused).length, 1);
    ids.push(results[0].run.id);
    const different = await repo.create(
      input({ idempotencyKey: key, requestHash: 'c'.repeat(64) }),
    );
    assert.equal(different.reused, true);
    assert.equal(different.run.requestHash, 'b'.repeat(64));
    const unkeyed = await Promise.all(
      Array.from({ length: 3 }, () => repo.create(input())),
    );
    ids.push(...unkeyed.map((r) => r.run.id));
    assert.equal(new Set(ids).size, 4);
    const seen = new Set();
    let cursor;
    for (let i = 0; i < 100; i++) {
      const page = await repo.list({ limit: 1, ...(cursor ? { cursor } : {}) });
      for (const row of page.items) {
        if (ids.includes(row.id)) {
          assert.equal(seen.has(row.id), false);
          seen.add(row.id);
        }
      }
      if (!page.nextCursor) break;
      const [time, id] = JSON.parse(
        Buffer.from(page.nextCursor, 'base64url').toString(),
      );
      cursor = { createdAt: new Date(time), id };
    }
    assert.deepEqual(seen, new Set(ids));
  } finally {
    try {
      await database
        .delete(comparisonRuns)
        .where(eq(comparisonRuns.baselineVersionId, baselineVersionId));
      await database
        .delete(baselineVersions)
        .where(eq(baselineVersions.id, baselineVersionId));
      await database.delete(baselines).where(eq(baselines.id, baselineId));
      await database.delete(artifacts).where(eq(artifacts.id, artifactId));
    } finally {
      await close();
    }
  }
});

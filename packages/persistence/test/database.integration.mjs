import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { eq } from 'drizzle-orm';
import {
  createRepositories,
  openDatabase,
  readDatabaseUrl,
} from '../dist/index.js';
import { artifacts, baselineVersions, comparisonRuns } from '../dist/schema.js';

async function expectPostgresError(tx, code, operation) {
  // A savepoint keeps a deliberately rejected write from aborting the fixture.
  await assert.rejects(
    tx.transaction(operation),
    (error) => (error.cause ?? error).code === code,
  );
}

test('repositories preserve comparison inputs and reject invalid results', async () => {
  const { database, close } = openDatabase(
    readDatabaseUrl(process.env.DATABASE_URL),
  );
  const rollbackFixture = new Error('roll back fixture');
  const runId = randomUUID();
  try {
    await assert.rejects(
      database.transaction(async (tx) => {
        const repo = createRepositories(tx);
        assert.equal(await repo.comparisonRuns.findById(runId), null);
        const register = async (digest) => {
          const id = randomUUID();
          return repo.artifacts.register({
            id,
            storageKey: `test/${id}.pdf`,
            sha256: digest.repeat(64),
            sizeBytes: 123n,
          });
        };
        const golden = await register('a');
        const generated = await register('b');
        assert.deepEqual(await repo.artifacts.findById(golden.id), golden);
        const baseline = await repo.baselines.create({
          id: randomUUID(),
          name: 'Golden PDF',
        });
        const version = await repo.baselines.addApprovedVersion({
          id: randomUUID(),
          baselineId: baseline.id,
          artifactId: golden.id,
          version: 1,
        });
        assert.deepEqual(
          await repo.baselines.findApprovedVersion(version.id),
          version,
        );
        const input = {
          id: runId,
          baselineVersionId: version.id,
          sourceReference: "source '123'",
          settings: { ignoreWhitespace: true },
          deadlineAt: new Date(Date.now() + 300_000),
        };
        await expectPostgresError(tx, '23503', (savepoint) =>
          createRepositories(savepoint).comparisonRuns.createQueued({
            ...input,
            baselineVersionId: randomUUID(),
          }),
        );
        const queued = await repo.comparisonRuns.createQueued(input);
        assert.equal(queued.status, 'queued');
        assert.equal(queued.verdict, null);
        assert.equal(queued.pollAttempts, 0);
        assert.deepEqual(queued.settings, input.settings);
        assert.deepEqual(queued.deadlineAt, input.deadlineAt);
        await repo.baselines.addApprovedVersion({
          id: randomUUID(),
          baselineId: baseline.id,
          artifactId: generated.id,
          version: 2,
        });
        assert.deepEqual(await repo.comparisonRuns.findById(runId), queued);

        await expectPostgresError(tx, '23514', (savepoint) =>
          savepoint
            .update(artifacts)
            .set({ sizeBytes: 5n })
            .where(eq(artifacts.id, golden.id)),
        );
        await expectPostgresError(tx, '23514', (savepoint) =>
          savepoint
            .update(baselineVersions)
            .set({ artifactId: generated.id })
            .where(eq(baselineVersions.id, version.id)),
        );
        await expectPostgresError(tx, '23514', (savepoint) =>
          savepoint
            .update(comparisonRuns)
            .set({ settings: {} })
            .where(eq(comparisonRuns.id, runId)),
        );
        await expectPostgresError(tx, '23514', (savepoint) =>
          savepoint
            .update(comparisonRuns)
            .set({ status: 'waiting' })
            .where(eq(comparisonRuns.id, runId)),
        );
        const finishedAt = new Date(queued.createdAt.getTime() + 1000);
        await expectPostgresError(tx, '23514', (savepoint) =>
          savepoint
            .update(comparisonRuns)
            .set({
              status: 'failed',
              verdict: 'mismatch',
              failureCode: 'RETRIEVAL',
              finishedAt,
            })
            .where(eq(comparisonRuns.id, runId)),
        );
        await tx
          .update(comparisonRuns)
          .set({
            status: 'completed',
            verdict: 'mismatch',
            generatedArtifactId: generated.id,
            finishedAt,
          })
          .where(eq(comparisonRuns.id, runId));
        const completed = await repo.comparisonRuns.findById(runId);
        assert.equal(completed.status, 'completed');
        assert.equal(completed.verdict, 'mismatch');
        await expectPostgresError(tx, '23514', (savepoint) =>
          savepoint
            .update(comparisonRuns)
            .set({ verdict: 'match' })
            .where(eq(comparisonRuns.id, runId)),
        );
        throw rollbackFixture;
      }),
      (error) => error === rollbackFixture,
    );
    assert.equal(
      await createRepositories(database).comparisonRuns.findById(runId),
      null,
    );
  } finally {
    await close();
  }
});

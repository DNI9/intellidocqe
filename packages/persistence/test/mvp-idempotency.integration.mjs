import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { sql } from 'drizzle-orm';
import {
  createMvpStore,
  openDatabase,
  readDatabaseUrl,
} from '../dist/index.js';

test('execution batch concurrent replay returns one identity and rejects conflicting payload', async () => {
  const { database, close } = openDatabase(
    readDatabaseUrl(process.env.DATABASE_URL),
  );
  const store = createMvpStore(database);
  const projectId = randomUUID();
  const projectKey = `IQE_${randomUUID().replaceAll('-', '')}`;
  try {
    await store.create('projects', projectId, {
      project_key: projectKey,
      name: 'Idempotency fixture',
    });
    const payload = {
      project_id: projectId,
      external_run_id: randomUUID(),
      framework: 'cucumber',
      environment: 'qa',
    };
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        store.createOrReuse('execution_batches', randomUUID(), payload),
      ),
    );
    const ids = new Set(results.map((item) => item.row.id));
    assert.equal(ids.size, 1);
    assert.equal(results.filter((item) => !item.reused).length, 1);
    await assert.rejects(
      store.createOrReuse('execution_batches', randomUUID(), {
        ...payload,
        environment: 'uat',
      }),
      (error) => error.code === '23505',
    );
    const newRun = await store.createOrReuse(
      'execution_batches',
      randomUUID(),
      { ...payload, external_run_id: randomUUID() },
    );
    assert.equal(newRun.reused, false);
  } finally {
    try {
      await database.execute(
        sql`DELETE FROM intellidocqe.execution_batches WHERE project_id=${projectId}`,
      );
      await database.execute(
        sql`DELETE FROM intellidocqe.projects WHERE id=${projectId}`,
      );
    } finally {
      await close();
    }
  }
});

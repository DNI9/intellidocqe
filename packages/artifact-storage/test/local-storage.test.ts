import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLocalArtifactStorage } from '../src/index.js';
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});
it('stores PDFs by content hash, reuses retries and reads after restart', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'iqe-'));
  dirs.push(dir);
  const bytes = Buffer.from('%PDF-1.7\nexample');
  const store = createLocalArtifactStorage(dir);
  const first = await store.putPdf(bytes);
  expect(await store.putPdf(bytes)).toEqual(first);
  expect(
    Buffer.from(await createLocalArtifactStorage(dir).read(first)),
  ).toEqual(bytes);
});
it('rejects invalid content and traversal', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'iqe-'));
  dirs.push(dir);
  const store = createLocalArtifactStorage(dir);
  await expect(store.putPdf(Buffer.from('not pdf'))).rejects.toThrow();
  await expect(store.exists('../secret')).rejects.toThrow();
});

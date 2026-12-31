import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createLocalArtifactStorage } from '../src/index.js';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'iqe-'));
  dirs.push(dir);
  return dir;
}

it('stores PDFs by content hash, reuses retries and reads after restart', async () => {
  const dir = await makeTempDir();
  const bytes = Buffer.from('%PDF-1.7\nexample');
  const store = createLocalArtifactStorage(dir);
  const first = await store.putPdf(bytes);
  expect(await store.putPdf(bytes)).toEqual(first);
  expect(await store.exists(first.storageKey)).toBe(true);
  expect(
    Buffer.from(await createLocalArtifactStorage(dir).read(first)),
  ).toEqual(bytes);
});

it('handles concurrent identical writes and supports all artifact kinds', async () => {
  const dir = await makeTempDir();
  const store = createLocalArtifactStorage(dir);
  const pdf = Buffer.from('%PDF-1.4\nconcurrent');
  const results = await Promise.all(
    Array.from({ length: 8 }, () => store.putPdf(pdf)),
  );
  for (const result of results) {
    expect(result).toEqual(results[0]);
  }
  const report = await store.put('report', Buffer.from('{"verdict":"match"}'));
  expect(report.storageKey.endsWith('.json')).toBe(true);
  expect(Buffer.from(await store.read(report)).toString()).toBe(
    '{"verdict":"match"}',
  );
  const png = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
  ]);
  const screenshot = await store.put('screenshot', png);
  expect(screenshot.storageKey.endsWith('.png')).toBe(true);
  expect(Buffer.from(await store.read(screenshot))).toEqual(png);
  const log = await store.put('log', Buffer.from('step passed'));
  expect(log.storageKey.endsWith('.log')).toBe(true);
  const payload = await store.put('payload', Buffer.from('raw bytes'));
  expect(payload.storageKey.endsWith('.bin')).toBe(true);
});

it('rejects invalid content, oversized payloads, missing files and traversal', async () => {
  const dir = await makeTempDir();
  const store = createLocalArtifactStorage(dir, 64);
  await expect(store.putPdf(Buffer.from('not pdf'))).rejects.toThrow();
  await expect(
    store.put('screenshot', Buffer.from('not png')),
  ).rejects.toThrow();
  await expect(store.put('log', Buffer.alloc(0))).rejects.toThrow();
  await expect(
    store.putPdf(Buffer.concat([Buffer.from('%PDF-'), Buffer.alloc(100)])),
  ).rejects.toThrow();
  await expect(store.exists('../secret')).rejects.toThrow();
  const missingKey = `${'a'.repeat(2)}/${'a'.repeat(64)}.pdf`;
  expect(await store.exists(missingKey)).toBe(false);
  await expect(
    store.read({
      storageKey: missingKey,
      sha256: 'a'.repeat(64),
      sizeBytes: 10n,
    }),
  ).rejects.toThrow();
});

it('detects corrupt existing artifacts and rejects symlinks', async () => {
  const dir = await makeTempDir();
  const outside = await makeTempDir();
  const store = createLocalArtifactStorage(dir);
  const bytes = Buffer.from('%PDF-1.7\noriginal');
  const stored = await store.putPdf(bytes);
  const [shard, fileName] = stored.storageKey.split('/') as [string, string];
  const filePath = join(dir, shard, fileName);

  // Corrupt existing file: both read and retry putPdf must reject it.
  await writeFile(filePath, Buffer.from('%PDF-1.7\ncorrupted'));
  await expect(store.read(stored)).rejects.toThrow(/integrity/i);
  await expect(store.putPdf(bytes)).rejects.toThrow(/integrity/i);

  // Replace with symlink to outside file (Unix).
  if (process.platform !== 'win32') {
    const targetFile = join(outside, 'secret.pdf');
    await writeFile(targetFile, bytes);
    await rm(filePath);
    await symlink(targetFile, filePath);
    await expect(store.exists(stored.storageKey)).rejects.toThrow(/regular/);
    await expect(store.read(stored)).rejects.toThrow(/regular/);

    const evilDir = join(dir, 'ff');
    await symlink(outside, evilDir);
    const fakeKey = `ff/${'f'.repeat(64)}.pdf`;
    await expect(store.exists(fakeKey)).rejects.toThrow(/real directory/);
  }
});

it('cleans up stale temp files and unreferenced orphans without deleting referenced artifacts', async () => {
  const dir = await makeTempDir();
  const store = createLocalArtifactStorage(dir);
  const kept = await store.putPdf(Buffer.from('%PDF-1.7\nkeep'));
  const orphan = await store.putPdf(Buffer.from('%PDF-1.7\norphan'));
  const [shard] = kept.storageKey.split('/') as [string];
  const digest = createHash('sha256').update('temp').digest('hex');
  const staleTemp = join(
    dir,
    shard,
    `${digest}.pdf.11111111-1111-4111-8111-111111111111.tmp`,
  );
  const freshTemp = join(
    dir,
    shard,
    `${digest}.pdf.22222222-2222-4222-8222-222222222222.tmp`,
  );
  await writeFile(staleTemp, 'stale');
  await writeFile(freshTemp, 'fresh');
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
  await utimes(staleTemp, twoHoursAgo, twoHoursAgo);

  const report = await store.cleanupOrphans({
    maxTempAgeMs: 60 * 60 * 1000,
    referencedKeys: new Set([kept.storageKey]),
  });
  expect(report.removedOrphanFiles).toEqual([orphan.storageKey]);
  expect(report.removedTempFiles).toHaveLength(1);
  expect(await store.exists(kept.storageKey)).toBe(true);
  expect(await store.exists(orphan.storageKey)).toBe(false);
});

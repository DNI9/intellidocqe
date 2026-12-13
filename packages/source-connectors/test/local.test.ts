import { mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createLocalFolderSource } from '../src/index.js';

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0))
    await rm(folder, { recursive: true, force: true });
});
async function setup() {
  const folder = await mkdtemp(join(tmpdir(), 'intellidocqe-source-'));
  folders.push(folder);
  return { folder, source: createLocalFolderSource(folder, 1024) };
}
const pdf = Buffer.from('%PDF-1.7\nexample PDF test bytes\n%%EOF');

it('waits for atomic publication and retrieves exact bytes', async () => {
  const { folder, source } = await setup();
  expect(await source.checkAvailability('run-123')).toBe('PENDING');
  expect(await source.retrieve('run-123')).toBeNull();
  await writeFile(join(folder, 'run-123.pdf.tmp'), pdf);
  expect(await source.checkAvailability('run-123')).toBe('PENDING');
  await rename(join(folder, 'run-123.pdf.tmp'), join(folder, 'run-123.pdf'));
  expect(await source.checkAvailability('run-123')).toBe('READY');
  expect(Buffer.from((await source.retrieve('run-123'))!)).toEqual(pdf);
});

it('rejects traversal, invalid signatures, oversized and symlink files', async () => {
  const { folder, source } = await setup();
  await expect(source.retrieve('../secret')).rejects.toMatchObject({
    code: 'INVALID_ID',
  });
  await expect(source.checkAvailability('..')).rejects.toMatchObject({
    code: 'INVALID_ID',
  });
  await writeFile(join(folder, 'bad.pdf'), Buffer.from('not a PDF'));
  await expect(source.retrieve('bad')).rejects.toMatchObject({
    code: 'INVALID_PDF',
  });
  await writeFile(
    join(folder, 'huge.pdf'),
    Buffer.concat([pdf, Buffer.alloc(1024)]),
  );
  await expect(source.retrieve('huge')).rejects.toMatchObject({
    code: 'TOO_LARGE',
  });

  try {
    await symlink(join(folder, 'bad.pdf'), join(folder, 'linked.pdf'));
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;

    if (
      process.platform === 'win32' &&
      (code === 'EPERM' || code === 'EACCES')
    ) {
      return; // Windows does not permit symlink creation
    }

    throw error;
  }

  await expect(source.retrieve('linked')).rejects.toMatchObject({
    code: 'UNAVAILABLE',
  });
});

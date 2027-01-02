import type { DocumentSource, DocumentState } from '@intellidocqe/application';
import { DocumentError, documentIdPattern } from '@intellidocqe/application';
import { constants } from 'node:fs';
import { lstat, open, realpath, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';

/** A source must be a dedicated, trusted directory, not writable by API clients. */
export function createLocalFolderSource(
  directory: string,
  maxBytes: number,
): DocumentSource {
  if (!directory || !Number.isSafeInteger(maxBytes) || maxBytes < 8) {
    throw new Error('Invalid local document source configuration');
  }

  const root = resolve(directory);
  const noFollow = constants.O_NOFOLLOW ?? 0;

  async function read(
    id: string,
    includeBytes: boolean,
  ): Promise<DocumentState | Uint8Array | null> {
    if (!documentIdPattern.test(id)) throw new DocumentError('INVALID_ID');

    const target = join(root, `${id}.pdf`);
    let handle: Awaited<ReturnType<typeof open>> | undefined;

    try {
      const rootPath = await realpath(root);
      const rootMismatch =
        process.platform === 'win32'
          ? rootPath.toLowerCase() !== root.toLowerCase()
          : rootPath !== root;
      if (rootMismatch) throw new DocumentError('UNAVAILABLE');

      // Reject symlinks, hard links, directories and other special files.
      const entry = await lstat(target);
      if (!entry.isFile() || entry.isSymbolicLink() || entry.nlink !== 1) {
        throw new DocumentError('UNAVAILABLE');
      }

      handle = await open(
        target,
        constants.O_RDONLY | constants.O_NONBLOCK | noFollow,
      );

      // Use bigint stats throughout; do not mix number and bigint metadata.
      const metadata = await handle.stat({ bigint: true });
      if (!metadata.isFile() || metadata.nlink !== 1n) {
        throw new DocumentError('UNAVAILABLE');
      }
      if (metadata.size > BigInt(maxBytes)) {
        throw new DocumentError('TOO_LARGE');
      }
      if (metadata.size < 8n) throw new DocumentError('INVALID_PDF');

      const prefix = Buffer.alloc(8);
      const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
      if (
        bytesRead !== prefix.length ||
        !prefix.subarray(0, 5).equals(Buffer.from('%PDF-'))
      ) {
        throw new DocumentError('INVALID_PDF');
      }

      if (!includeBytes) return 'READY';

      // Safe after the maxBytes check above.
      const bytes = Buffer.alloc(Number(metadata.size));
      let offset = 0;
      while (offset < bytes.length) {
        const part = await handle.read(
          bytes,
          offset,
          bytes.length - offset,
          offset,
        );
        if (part.bytesRead === 0) throw new DocumentError('UNAVAILABLE');
        offset += part.bytesRead;
      }

      const after = await handle.stat({ bigint: true });
      const pathInfo = await stat(target, { bigint: true });

      const fileChanged =
        after.size !== metadata.size || after.mtimeNs !== metadata.mtimeNs;
      const pathChanged =
        pathInfo.size !== after.size || pathInfo.mtimeNs !== after.mtimeNs;
      const identityChanged =
        process.platform !== 'win32' &&
        (after.ino !== metadata.ino ||
          after.dev !== metadata.dev ||
          pathInfo.ino !== after.ino ||
          pathInfo.dev !== after.dev);

      if (fileChanged || pathChanged || identityChanged) {
        throw new DocumentError('UNAVAILABLE');
      }

      return bytes;
    } catch (error) {
      if (error instanceof DocumentError) throw error;
      if (typeof error === 'object' && error !== null && 'code' in error) {
        if (error.code === 'ENOENT') return null;
      }
      throw new DocumentError('UNAVAILABLE');
    } finally {
      await handle?.close();
    }
  }

  return {
    async submit(request) {
      const state = await read(request.documentId, false);
      return {
        status: state === null ? 'submitted' : 'ready',
        correlationId: request.correlationId ?? request.documentId,
      };
    },
    async checkAvailability(id) {
      return (await read(id, false)) === null ? 'PENDING' : 'READY';
    },
    async retrieve(id) {
      const result = await read(id, true);
      return result === null ? null : (result as Uint8Array);
    },
  };
}

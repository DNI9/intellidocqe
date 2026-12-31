import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  copyFile,
  link,
  mkdir,
  open,
  readFile,
  rm,
  stat,
} from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

const UNSUPPORTED_LINK_CODES = new Set([
  'EACCES',
  'EPERM',
  'ENOSYS',
  'EXDEV',
  'EOPNOTSUPP',
]);

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}

export interface StoredArtifact {
  storageKey: string;
  sha256: string;
  sizeBytes: bigint;
}

/** Content-addressed immutable local storage. Metadata registration belongs to persistence. */
export function createLocalArtifactStorage(
  rootDirectory: string,
  maxBytes = 50 * 1024 * 1024,
) {
  const root = resolve(rootDirectory);
  const target = (key: string) => {
    if (!/^[a-f0-9]{2}\/[a-f0-9]{64}\.pdf$/.test(key))
      throw new Error('Invalid artifact key');
    const path = resolve(root, key);
    if (!path.startsWith(root + sep))
      throw new Error('Artifact path outside root');
    return path;
  };
  return {
    async putPdf(bytes: Uint8Array): Promise<StoredArtifact> {
      if (
        bytes.length < 5 ||
        bytes.length > maxBytes ||
        Buffer.from(bytes.subarray(0, 5)).toString() !== '%PDF-'
      ) {
        throw new Error('Invalid PDF or size limit exceeded');
      }
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      const storageKey = `${sha256.slice(0, 2)}/${sha256}.pdf`;
      const path = target(storageKey);
      await mkdir(join(root, sha256.slice(0, 2)), { recursive: true });
      const temp = `${path}.${randomUUID()}.tmp`;
      const file = await open(temp, 'wx', 0o600);
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      try {
        // Atomic exclusive publish. Never replace a previously stored artifact.
        try {
          await link(temp, path);
        } catch (error) {
          const code = errorCode(error);
          if (code === 'EEXIST') {
            // Existing artifact is verified below.
          } else if (
            typeof code === 'string' &&
            UNSUPPORTED_LINK_CODES.has(code)
          ) {
            // Some filesystems (for example Android app storage) forbid hard
            // links. Fall back to an exclusive copy so existing artifacts are
            // still never replaced.
            try {
              await copyFile(temp, path, constants.COPYFILE_EXCL);
            } catch (copyError) {
              if (errorCode(copyError) !== 'EEXIST') throw copyError;
            }
          } else {
            throw error;
          }
        }
        const existing = await readFile(path);
        if (createHash('sha256').update(existing).digest('hex') !== sha256) {
          throw new Error('Existing artifact is corrupt');
        }
        return { storageKey, sha256, sizeBytes: BigInt(bytes.length) };
      } finally {
        await rm(temp, { force: true });
      }
    },
    async read(artifact: StoredArtifact): Promise<Uint8Array> {
      const bytes = await readFile(target(artifact.storageKey));
      if (
        BigInt(bytes.length) !== artifact.sizeBytes ||
        createHash('sha256').update(bytes).digest('hex') !== artifact.sha256
      ) {
        throw new Error('Artifact integrity verification failed');
      }
      return bytes;
    },
    async exists(key: string): Promise<boolean> {
      try {
        await stat(target(key));
        return true;
      } catch (error) {
        if (
          error instanceof Error &&
          'code' in error &&
          error.code === 'ENOENT'
        )
          return false;
        throw error;
      }
    },
  };
}

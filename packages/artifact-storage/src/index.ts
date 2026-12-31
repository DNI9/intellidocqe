import type {
  ArtifactKind,
  ArtifactStoragePort,
  OrphanCleanupOptions,
  OrphanCleanupResult,
  StoredArtifact,
} from '@intellidocqe/application';
import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  realpath,
  rm,
} from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

export type {
  ArtifactKind,
  ArtifactStoragePort,
  OrphanCleanupOptions,
  OrphanCleanupResult,
  StoredArtifact,
};

const UNSUPPORTED_LINK_CODES = new Set([
  'EACCES',
  'EPERM',
  'ENOSYS',
  'EXDEV',
  'EOPNOTSUPP',
]);

const ARTIFACT_KEY_PATTERN =
  /^[a-f0-9]{2}\/[a-f0-9]{64}\.(pdf|json|png|log|bin)$/;
const SHARD_DIR_PATTERN = /^[a-f0-9]{2}$/;
const TEMP_FILE_PATTERN =
  /^[a-f0-9]{64}\.(pdf|json|png|log|bin)\.[0-9a-f-]{36}\.tmp$/;

const EXTENSION_BY_KIND: Record<ArtifactKind, string> = {
  pdf: 'pdf',
  report: 'json',
  screenshot: 'png',
  log: 'log',
  payload: 'bin',
  other: 'bin',
};

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PDF_MAGIC = Buffer.from('%PDF-');

function errorCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined;
}

function validatePayload(
  kind: ArtifactKind,
  bytes: Uint8Array,
  maxBytes: number,
): void {
  if (bytes.length === 0 || bytes.length > maxBytes) {
    throw new Error('Invalid artifact or size limit exceeded');
  }
  if (kind === 'pdf') {
    if (
      bytes.length < 5 ||
      !Buffer.from(bytes.subarray(0, 5)).equals(PDF_MAGIC)
    ) {
      throw new Error('Invalid PDF or size limit exceeded');
    }
  } else if (kind === 'screenshot') {
    if (
      bytes.length < PNG_MAGIC.length ||
      !Buffer.from(bytes.subarray(0, PNG_MAGIC.length)).equals(PNG_MAGIC)
    ) {
      throw new Error('Invalid PNG screenshot');
    }
  }
}

/** Content-addressed immutable local storage. Metadata registration belongs to persistence. */
export function createLocalArtifactStorage(
  rootDirectory: string,
  maxBytes = 50 * 1024 * 1024,
): ArtifactStoragePort {
  if (!rootDirectory || !Number.isSafeInteger(maxBytes) || maxBytes < 8) {
    throw new Error('Invalid local artifact storage configuration');
  }
  const root = resolve(rootDirectory);
  const noFollow = constants.O_NOFOLLOW ?? 0;

  function assertValidKey(key: string): void {
    if (!ARTIFACT_KEY_PATTERN.test(key)) {
      throw new Error('Invalid artifact key');
    }
    const path = resolve(root, key);
    if (!path.startsWith(root + sep)) {
      throw new Error('Artifact path outside root');
    }
  }

  async function assertRootSafe(createIfMissing: boolean): Promise<string> {
    if (createIfMissing) {
      await mkdir(root, { recursive: true });
    }
    const entry = await lstat(root);
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new Error('Artifact root must be a real directory');
    }
    // Allow OS-level symlinked parents (e.g. /var -> /private/var on macOS),
    // while enforcing that the leaf root itself is not a symlink and returning
    // the canonical path for containment checks below.
    return realpath(root);
  }

  async function assertShardSafe(
    canonicalRoot: string,
    shard: string,
    createIfMissing: boolean,
  ): Promise<string> {
    if (!SHARD_DIR_PATTERN.test(shard)) {
      throw new Error('Invalid artifact shard');
    }
    const shardPath = join(canonicalRoot, shard);
    if (createIfMissing) {
      await mkdir(shardPath, { recursive: true });
    }
    const entry = await lstat(shardPath);
    if (entry.isSymbolicLink() || !entry.isDirectory()) {
      throw new Error('Artifact shard must be a real directory');
    }
    const canonicalShard = await realpath(shardPath);
    if (
      !canonicalShard.startsWith(canonicalRoot + sep) ||
      dirname(canonicalShard) !== canonicalRoot
    ) {
      throw new Error('Artifact shard escapes storage root');
    }
    return canonicalShard;
  }

  async function readVerifiedFile(
    canonicalRoot: string,
    key: string,
    expectedSha256: string,
    expectedSizeBytes?: bigint,
  ): Promise<Uint8Array> {
    assertValidKey(key);
    const [shard, fileName] = key.split('/') as [string, string];
    const canonicalShard = await assertShardSafe(canonicalRoot, shard, false);
    const filePath = join(canonicalShard, fileName);

    const entry = await lstat(filePath);
    if (entry.isSymbolicLink() || !entry.isFile()) {
      throw new Error('Artifact must be a regular file');
    }

    const handle = await open(
      filePath,
      constants.O_RDONLY | constants.O_NONBLOCK | noFollow,
    );
    try {
      const metadata = await handle.stat({ bigint: true });
      if (!metadata.isFile()) {
        throw new Error('Artifact must be a regular file');
      }
      if (metadata.size > BigInt(maxBytes)) {
        throw new Error('Artifact integrity verification failed');
      }
      if (
        expectedSizeBytes !== undefined &&
        metadata.size !== expectedSizeBytes
      ) {
        throw new Error('Artifact integrity verification failed');
      }
      const bytes = Buffer.alloc(Number(metadata.size));
      let offset = 0;
      while (offset < bytes.length) {
        const part = await handle.read(
          bytes,
          offset,
          bytes.length - offset,
          offset,
        );
        if (part.bytesRead === 0) {
          throw new Error('Artifact integrity verification failed');
        }
        offset += part.bytesRead;
      }
      const digest = createHash('sha256').update(bytes).digest('hex');
      if (digest !== expectedSha256) {
        throw new Error('Artifact integrity verification failed');
      }
      return bytes;
    } finally {
      await handle.close();
    }
  }

  async function put(
    kind: ArtifactKind,
    bytes: Uint8Array,
  ): Promise<StoredArtifact> {
    validatePayload(kind, bytes, maxBytes);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const ext = EXTENSION_BY_KIND[kind];
    const shard = sha256.slice(0, 2);
    const fileName = `${sha256}.${ext}`;
    const storageKey = `${shard}/${fileName}`;
    assertValidKey(storageKey);

    const canonicalRoot = await assertRootSafe(true);
    const canonicalShard = await assertShardSafe(canonicalRoot, shard, true);
    const path = join(canonicalShard, fileName);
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
          try {
            await copyFile(temp, path, constants.COPYFILE_EXCL);
          } catch (copyError) {
            if (errorCode(copyError) !== 'EEXIST') throw copyError;
          }
        } else {
          throw error;
        }
      }
      await readVerifiedFile(
        canonicalRoot,
        storageKey,
        sha256,
        BigInt(bytes.length),
      );
      return { storageKey, sha256, sizeBytes: BigInt(bytes.length) };
    } finally {
      await rm(temp, { force: true });
    }
  }

  async function resolveRegularFile(key: string): Promise<string | null> {
    assertValidKey(key);
    try {
      const canonicalRoot = await assertRootSafe(false);
      const [shard, fileName] = key.split('/') as [string, string];
      const canonicalShard = await assertShardSafe(canonicalRoot, shard, false);
      const filePath = join(canonicalShard, fileName);
      const entry = await lstat(filePath);
      if (entry.isSymbolicLink() || !entry.isFile()) {
        throw new Error('Artifact must be a regular file');
      }
      return filePath;
    } catch (error) {
      if (errorCode(error) === 'ENOENT') return null;
      throw error;
    }
  }

  return {
    put,
    putPdf(bytes: Uint8Array): Promise<StoredArtifact> {
      return put('pdf', bytes);
    },
    async read(artifact: StoredArtifact): Promise<Uint8Array> {
      const canonicalRoot = await assertRootSafe(false);
      return readVerifiedFile(
        canonicalRoot,
        artifact.storageKey,
        artifact.sha256,
        artifact.sizeBytes,
      );
    },
    async exists(key: string): Promise<boolean> {
      return (await resolveRegularFile(key)) !== null;
    },
    async delete(key: string): Promise<void> {
      const filePath = await resolveRegularFile(key);
      if (filePath) await rm(filePath, { force: true });
    },
    async cleanupOrphans(
      options: OrphanCleanupOptions = {},
    ): Promise<OrphanCleanupResult> {
      const maxTempAgeMs = options.maxTempAgeMs ?? 60 * 60 * 1000;
      const now = Date.now();
      const removedTempFiles: string[] = [];
      const removedOrphanFiles: string[] = [];
      let canonicalRoot: string;
      try {
        canonicalRoot = await assertRootSafe(false);
      } catch (error) {
        if (errorCode(error) === 'ENOENT') {
          return { removedTempFiles, removedOrphanFiles };
        }
        throw error;
      }
      const shards = await readdir(canonicalRoot);
      for (const shard of shards) {
        if (!SHARD_DIR_PATTERN.test(shard)) continue;
        let canonicalShard: string;
        try {
          canonicalShard = await assertShardSafe(canonicalRoot, shard, false);
        } catch {
          continue;
        }
        const entries = await readdir(canonicalShard);
        for (const name of entries) {
          const fullPath = join(canonicalShard, name);
          let entry;
          try {
            entry = await lstat(fullPath);
          } catch {
            continue;
          }
          if (entry.isSymbolicLink() || !entry.isFile()) continue;
          const relativeKey = `${shard}/${name}`;
          if (TEMP_FILE_PATTERN.test(name)) {
            if (now - entry.mtimeMs >= maxTempAgeMs) {
              await rm(fullPath, { force: true });
              removedTempFiles.push(relativeKey);
            }
          } else if (
            options.referencedKeys &&
            ARTIFACT_KEY_PATTERN.test(relativeKey) &&
            !options.referencedKeys.has(relativeKey)
          ) {
            await rm(fullPath, { force: true });
            removedOrphanFiles.push(relativeKey);
          }
        }
      }
      return { removedTempFiles, removedOrphanFiles };
    },
  };
}

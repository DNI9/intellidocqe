import { createLocalArtifactStorage } from '@intellidocqe/artifact-storage';
import {
  createMvpStore,
  openDatabase,
  readDatabaseUrl,
} from '@intellidocqe/persistence';

const storageDir = process.env.ARTIFACT_STORAGE_DIR;
if (!storageDir) {
  console.error('ARTIFACT_STORAGE_DIR must be set');
  process.exit(1);
}

const rawMaxAge = process.env.ORPHAN_MAX_TEMP_AGE_MS;
const maxTempAgeMs = rawMaxAge === undefined ? 3_600_000 : Number(rawMaxAge);
if (!Number.isFinite(maxTempAgeMs) || maxTempAgeMs < 0) {
  console.error('ORPHAN_MAX_TEMP_AGE_MS must be a non-negative number');
  process.exit(1);
}

const { database, close } = openDatabase(
  readDatabaseUrl(process.env.DATABASE_URL),
);
try {
  const mvp = createMvpStore(database);
  const storage = createLocalArtifactStorage(storageDir);
  const referencedKeys = await mvp.listReferencedArtifactKeys();
  const result = await storage.cleanupOrphans({ maxTempAgeMs, referencedKeys });
  console.log(
    JSON.stringify({
      referencedCount: referencedKeys.size,
      removedOrphanCount: result.removedOrphanFiles.length,
      removedTempCount: result.removedTempFiles.length,
      removedOrphanFiles: result.removedOrphanFiles,
      removedTempFiles: result.removedTempFiles,
    }),
  );
} finally {
  await close();
}

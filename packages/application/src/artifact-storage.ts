export type ArtifactKind =
  | 'pdf'
  | 'report'
  | 'screenshot'
  | 'log'
  | 'payload'
  | 'other';

export interface StoredArtifact {
  storageKey: string;
  sha256: string;
  sizeBytes: bigint;
}

export interface OrphanCleanupOptions {
  maxTempAgeMs?: number;
  referencedKeys?: ReadonlySet<string>;
}

export interface OrphanCleanupResult {
  removedTempFiles: string[];
  removedOrphanFiles: string[];
}

/** Framework-independent port for immutable content-addressed artifact storage. */
export interface ArtifactStoragePort {
  put(kind: ArtifactKind, bytes: Uint8Array): Promise<StoredArtifact>;
  putPdf(bytes: Uint8Array): Promise<StoredArtifact>;
  read(artifact: StoredArtifact): Promise<Uint8Array>;
  exists(storageKey: string): Promise<boolean>;
  delete(storageKey: string): Promise<void>;
  cleanupOrphans(options?: OrphanCleanupOptions): Promise<OrphanCleanupResult>;
}

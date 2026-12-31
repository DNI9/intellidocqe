import type { StoredArtifact } from './artifact-storage.js';

export interface BaselineVersionRecord {
  id: string;
  baselineId: string;
  version: number;
  artifactId: string;
  approvedAt: Date;
  artifact: {
    id: string;
    storageKey: string;
    sha256: string;
    sizeBytes: bigint;
    createdAt: Date;
  };
  downloadUrl: string;
}

export interface BaselineSummary {
  id: string;
  projectId: string | null;
  documentType: string | null;
  name: string;
  archivedAt: Date | null;
  createdAt: Date;
  versionCount: number;
  latestVersion: BaselineVersionRecord | null;
}

export interface BaselineListFilter {
  projectId?: string | undefined;
  documentType?: string | undefined;
  includeArchived?: boolean | undefined;
  limit: number;
  cursor?: { time: Date; id: string } | undefined;
}

export type CreateBaselineOutcome =
  | { outcome: 'created'; baseline: BaselineSummary }
  | { outcome: 'project_not_found' };

export type CreateBaselineVersionOutcome =
  | {
      outcome: 'created';
      version: BaselineVersionRecord;
      reusedArtifact: boolean;
    }
  | { outcome: 'baseline_not_found' }
  | { outcome: 'artifact_not_found' }
  | { outcome: 'version_conflict' }
  | { outcome: 'artifact_conflict' };

export interface BaselineStore {
  createBaseline(input: {
    id: string;
    name: string;
    projectId?: string | undefined;
    documentType?: string | undefined;
  }): Promise<CreateBaselineOutcome>;
  getBaseline(baselineId: string): Promise<BaselineSummary | null>;
  listBaselines(filter: BaselineListFilter): Promise<{
    items: BaselineSummary[];
    nextCursor: string | null;
  }>;
  archiveBaseline(baselineId: string): Promise<BaselineSummary | null>;
  listVersions(baselineId: string): Promise<BaselineVersionRecord[] | null>;
  getVersion(
    baselineId: string,
    versionId: string,
  ): Promise<BaselineVersionRecord | null>;
  createVersionFromArtifact(input: {
    versionId: string;
    baselineId: string;
    artifactId: string;
    version?: number | undefined;
  }): Promise<CreateBaselineVersionOutcome>;
  createVersionWithArtifact(
    input: StoredArtifact & {
      artifactId: string;
      versionId: string;
      baselineId: string;
      version?: number | undefined;
    },
  ): Promise<CreateBaselineVersionOutcome>;
}

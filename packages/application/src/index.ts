export type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | JsonObject;
export type JsonObject = { readonly [key: string]: JsonValue };

export type RunStatus =
  | 'queued'
  | 'waiting'
  | 'running'
  | 'completed'
  | 'failed'
  | 'timed_out';
export type RunVerdict = 'match' | 'mismatch';

export interface ArtifactInput {
  id: string;
  storageKey: string;
  sha256: string;
  sizeBytes: bigint;
}
export interface Artifact extends ArtifactInput {
  createdAt: Date;
}
export interface BaselineInput {
  id: string;
  name: string;
}
export interface Baseline extends BaselineInput {
  createdAt: Date;
}
export interface ApprovedBaselineVersionInput {
  id: string;
  baselineId: string;
  version: number;
  artifactId: string;
}
export interface ApprovedBaselineVersion extends ApprovedBaselineVersionInput {
  approvedAt: Date;
}
export interface QueuedRunInput {
  id: string;
  baselineVersionId: string;
  sourceReference: string;
  settings: JsonObject;
  deadlineAt: Date;
}
export interface ComparisonRun extends QueuedRunInput {
  status: RunStatus;
  verdict: RunVerdict | null;
  nextPollAt: Date | null;
  pollAttempts: number;
  generatedArtifactId: string | null;
  reportArtifactId: string | null;
  summary: JsonObject | null;
  failureCode: string | null;
  createdAt: Date;
  finishedAt: Date | null;
}

export interface ArtifactRepository {
  register(input: ArtifactInput): Promise<Artifact>;
  findById(id: string): Promise<Artifact | null>;
}
export interface BaselineRepository {
  create(input: BaselineInput): Promise<Baseline>;
  addApprovedVersion(
    input: ApprovedBaselineVersionInput,
  ): Promise<ApprovedBaselineVersion>;
  findApprovedVersion(id: string): Promise<ApprovedBaselineVersion | null>;
}
export interface ComparisonRunRepository {
  createQueued(input: QueuedRunInput): Promise<ComparisonRun>;
  findById(id: string): Promise<ComparisonRun | null>;
}

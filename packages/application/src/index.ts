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

/** Document IDs are opaque references, never filesystem paths. */
export const documentIdPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
export type DocumentState = 'PENDING' | 'READY';
export interface DocumentSubmitRequest {
  documentId: string;
  documentType: string;
  correlationId?: string | null | undefined;
  payload?: JsonObject | null | undefined;
}
export interface DocumentSubmitResult {
  status: 'submitted' | 'ready';
  correlationId?: string | null | undefined;
}
export interface DocumentSource {
  submit?(request: DocumentSubmitRequest): Promise<DocumentSubmitResult>;
  checkAvailability(id: string): Promise<DocumentState>;
  retrieve(id: string): Promise<Uint8Array | null>;
}
export class DocumentError extends Error {
  constructor(
    readonly code: 'INVALID_ID' | 'TOO_LARGE' | 'INVALID_PDF' | 'UNAVAILABLE',
  ) {
    super(code);
    this.name = 'DocumentError';
  }
}
export function createDocumentAcquisitionService(source: DocumentSource) {
  function validate(id: string): void {
    if (!documentIdPattern.test(id)) throw new DocumentError('INVALID_ID');
  }
  return {
    async submit(
      request: DocumentSubmitRequest,
    ): Promise<DocumentSubmitResult> {
      validate(request.documentId);
      if (source.submit) return source.submit(request);
      return { status: 'submitted', correlationId: request.correlationId };
    },
    async status(id: string): Promise<DocumentState> {
      validate(id);
      return source.checkAvailability(id);
    },
    async content(id: string): Promise<Uint8Array | null> {
      validate(id);
      return source.retrieve(id);
    },
  };
}
export type DocumentAcquisitionService = ReturnType<
  typeof createDocumentAcquisitionService
>;

export {
  createRunService,
  RunError,
  type RunStore,
  type StoredRun,
  type RunPage,
  type SubmitRun,
  type RunService,
} from './run-service.js';

export {
  createTriggerService,
  TriggerError,
  type TriggerInput,
  type TriggerResult,
  type TriggerService,
  type TriggerStepInput,
  type TriggerStore,
} from './trigger-service.js';

export type {
  ArtifactKind,
  ArtifactStoragePort,
  OrphanCleanupOptions,
  OrphanCleanupResult,
  StoredArtifact,
} from './artifact-storage.js';

export type {
  CatalogStore,
  ProjectTreeNode,
  ProjectTreeNodeType,
  ResolvedTag,
} from './catalog-service.js';

export {
  PdfComparisonError,
  type ClaimedComparisonRun,
  type ComparisonFinding,
  type ComparisonJobStore,
  type ComparisonResult,
  type ComparisonSettings,
  type FindingSeverity,
  type MarkWaitingResult,
  type PdfComparatorPort,
  type TransitionOutcome,
} from './comparison-jobs.js';

export type {
  AttemptDetail,
  AttemptStatus,
  AutomationCounts,
  ComparisonCounts,
  ComparisonDetail,
  DocumentRequestAttemptItem,
  EventLogItem,
  EvidenceMetadata,
  LinkedComparisonSummary,
  NodeSummary,
  ProjectEventLogItem,
  ProjectSummary,
  ReportingStore,
  ScenarioHistoryItem,
} from './reporting.js';

export type {
  BaselineListFilter,
  BaselineStore,
  BaselineSummary,
  BaselineVersionRecord,
  CreateBaselineOutcome,
  CreateBaselineVersionOutcome,
} from './baselines.js';

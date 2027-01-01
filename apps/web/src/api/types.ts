export type ArtifactKind =
  | 'pdf'
  | 'report'
  | 'screenshot'
  | 'log'
  | 'payload'
  | 'other';

export type RunStatus =
  | 'queued'
  | 'waiting'
  | 'running'
  | 'completed'
  | 'failed'
  | 'timed_out';

export type RunVerdict = 'match' | 'mismatch';

export type BatchStatus = 'running' | 'passed' | 'failed' | 'cancelled';

export type AttemptStatus =
  | 'running'
  | 'passed'
  | 'failed'
  | 'blocked'
  | 'skipped';

export type StepStatus = 'passed' | 'failed' | 'skipped' | 'blocked';

export type DocumentRequestStatus =
  | 'pending'
  | 'submitted'
  | 'ready'
  | 'failed'
  | 'timed_out';

export type FindingSeverity = 'info' | 'warning' | 'error';

export type MvpResource =
  | 'projects'
  | 'project_node_types'
  | 'project_nodes'
  | 'test_cases'
  | 'automation_bindings'
  | 'test_data_sets'
  | 'test_data_versions'
  | 'execution_batches'
  | 'scenario_runs'
  | 'scenario_attempts'
  | 'step_results'
  | 'execution_events'
  | 'document_requests'
  | 'document_request_attempts'
  | 'evidence_links';

export type MvpRecord = Record<string, unknown> & { id?: string };

export interface HealthResponse {
  status: string;
}

export interface ReadinessResponse {
  status: string;
  database: 'ok' | 'error' | 'unconfigured';
  storage: 'ok' | 'error' | 'unconfigured';
}

export interface DocumentStatusResponse {
  documentId: string;
  source: string;
  status: 'PENDING' | 'READY';
}

export interface CursorPage<T> {
  items: T[];
  nextCursor: string | null;
}

export interface AutomationCounts {
  totalAttempts: number;
  running: number;
  passed: number;
  failed: number;
  blocked: number;
  skipped: number;
}

export interface ComparisonCounts {
  totalComparisons: number;
  queued: number;
  waiting: number;
  running: number;
  completed: number;
  failed: number;
  timedOut: number;
  match: number;
  mismatch: number;
  matchRate: number | null;
}

export interface NodeSummary {
  id: string;
  parentId: string | null;
  nodeKey: string;
  name: string;
  typeKey: string;
  typeLabel: string;
  depth: number;
  archivedAt: string | null;
  testCaseCount: number;
  automation: AutomationCounts;
  comparison: ComparisonCounts;
  children: NodeSummary[];
}

export interface ProjectSummary {
  projectId: string;
  projectKey: string;
  name: string;
  testCaseCount: number;
  automation: AutomationCounts;
  comparison: ComparisonCounts;
  nodes: NodeSummary[];
}

export interface LinkedComparisonSummary {
  id: string;
  documentRequestId: string | null;
  comparisonStatus: RunStatus;
  comparisonVerdict: RunVerdict | null;
  failureCode: string | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface ScenarioHistoryItem {
  attemptId: string;
  attemptNumber: number;
  scenarioRunId: string;
  batchId: string;
  environment: string;
  batchStatus: string;
  testCaseId: string;
  caseKey: string;
  testCaseName: string;
  nodeId: string;
  exampleKey: string;
  tags: string[];
  automationStatus: AttemptStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: string | null;
  comparisons: LinkedComparisonSummary[];
}

export interface EvidenceMetadata {
  id: string;
  artifactId: string;
  kind: ArtifactKind;
  storageKey: string;
  sha256: string;
  sizeBytes: string;
  createdAt: string;
  downloadUrl: string;
}

export interface NodePathEntry {
  id: string;
  nodeKey: string;
  name: string;
  typeKey: string;
  depth: number;
}

export interface AttemptDetail {
  attemptId: string;
  attemptNumber: number;
  automationStatus: AttemptStatus;
  startedAt: string;
  finishedAt: string | null;
  durationMs: string | null;
  dataVersion: {
    id: string;
    dataSetId: string;
    version: number;
    schemaVersion: string;
    payloadSha256: string;
  } | null;
  batch: {
    id: string;
    externalRunId: string;
    framework: string;
    environment: string;
    gitCommit: string | null;
    ciId: string | null;
    status: string;
    startedAt: string;
    finishedAt: string | null;
  };
  scenarioRun: {
    id: string;
    exampleKey: string;
    externalExecutionId: string;
    tags: string[];
  };
  project: { id: string; projectKey: string; name: string };
  testCase: { id: string; caseKey: string; name: string; nodeId: string };
  nodePath: NodePathEntry[];
  steps: Array<{
    id: string;
    sequenceNo: number;
    name: string;
    status: string;
    durationMs: string | null;
    errorMessage: string | null;
  }>;
  documentRequests: Array<{
    id: string;
    requestKey: string;
    documentType: string;
    sourceType: string;
    sourceReference: string;
    mode: string;
    correlationId: string | null;
    status: string;
    requestedAt: string;
    deadlineAt: string;
  }>;
  comparisons: Array<
    LinkedComparisonSummary & {
      summary: Record<string, unknown> | null;
      findingsCount: number;
    }
  >;
  evidence: EvidenceMetadata[];
}

export interface EventLogItem {
  id: string;
  attemptId: string;
  eventKey: string;
  eventType: string;
  safeMetadata: Record<string, unknown>;
  occurredAt: string;
}

export interface ComparisonFinding {
  id: string;
  pageNo: number | null;
  severity: FindingSeverity;
  category: string;
  summary: string;
  details?: Record<string, unknown> | null;
}

export interface ComparisonDetail {
  id: string;
  baselineVersionId: string;
  scenarioAttemptId: string | null;
  documentRequestId: string | null;
  sourceType: string;
  sourceReference: string;
  settings: Record<string, unknown>;
  comparisonStatus: RunStatus;
  comparisonVerdict: RunVerdict | null;
  failureCode: string | null;
  summary: Record<string, unknown> | null;
  generatedArtifactId: string | null;
  reportArtifactId: string | null;
  deadlineAt: string;
  createdAt: string;
  finishedAt: string | null;
  findingsTotal: number;
  findings: ComparisonFinding[];
  evidence: EvidenceMetadata[];
}

export interface ComparisonRunResponse {
  id: string;
  baselineVersionId: string;
  source: { type: string; documentId: string };
  comparisonOptions: { ignoreWhitespace: boolean };
  scenarioAttemptId: string | null;
  documentRequestId: string | null;
  status: RunStatus;
  verdict: RunVerdict | null;
  failureCode: string | null;
  deadlineAt: string;
  createdAt: string;
  finishedAt: string | null;
}

export interface BaselineVersion {
  id: string;
  baselineId: string;
  version: number;
  artifactId: string;
  approvedAt: string;
  artifact: {
    id: string;
    storageKey: string;
    sha256: string;
    sizeBytes: string;
    createdAt: string;
  };
  downloadUrl: string;
}

export interface BaselineSummary {
  id: string;
  projectId: string | null;
  documentType: string | null;
  name: string;
  archivedAt: string | null;
  createdAt: string;
  versionCount: number;
  latestVersion: BaselineVersion | null;
}

export interface BaselineVersionCreatedResponse {
  version: BaselineVersion;
  reusedArtifact: boolean;
}

export interface ProjectTreeNode {
  id: string;
  projectId: string;
  parentId: string | null;
  nodeKey: string;
  name: string;
  archivedAt: string | null;
  nodeType: {
    id: string;
    typeKey: string;
    label: string;
    depth: number;
  };
  children: ProjectTreeNode[];
}

export interface ResolvedTag {
  bindingId: string;
  framework: string;
  repository: string;
  scenarioKey: string;
  tag: string;
  testCase: {
    id: string;
    projectId: string;
    nodeId: string;
    caseKey: string;
    name: string;
    archivedAt: string | null;
  };
  project: {
    id: string;
    projectKey: string;
    name: string;
    archivedAt: string | null;
  };
  nodePath: NodePathEntry[];
}

export interface EvidenceUploadResponse {
  evidence: Record<string, unknown>;
  reused: boolean;
  artifact: {
    sha256: string;
    sizeBytes: string;
    kind: ArtifactKind;
  };
}

export interface ProjectRow {
  id: string;
  project_key: string;
  name: string;
  archived_at: string | null;
  created_at: string;
}

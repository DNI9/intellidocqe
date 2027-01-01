import type { ArtifactKind } from './artifact-storage.js';
import type { ComparisonFinding } from './comparison-jobs.js';
import type { JsonObject, RunStatus, RunVerdict } from './index.js';

export type AttemptStatus =
  | 'running'
  | 'passed'
  | 'failed'
  | 'blocked'
  | 'skipped';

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
  archivedAt: Date | null;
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
  createdAt: Date;
  finishedAt: Date | null;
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
  tags: readonly string[];
  automationStatus: AttemptStatus;
  startedAt: Date;
  finishedAt: Date | null;
  durationMs: bigint | null;
  comparisons: LinkedComparisonSummary[];
}

export interface EvidenceMetadata {
  id: string;
  artifactId: string;
  kind: ArtifactKind;
  storageKey: string;
  sha256: string;
  sizeBytes: bigint;
  createdAt: Date;
  downloadUrl: string;
}

export interface AttemptDetail {
  attemptId: string;
  attemptNumber: number;
  automationStatus: AttemptStatus;
  startedAt: Date;
  finishedAt: Date | null;
  durationMs: bigint | null;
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
    startedAt: Date;
    finishedAt: Date | null;
  };
  scenarioRun: {
    id: string;
    exampleKey: string;
    externalExecutionId: string;
    tags: readonly string[];
  };
  project: { id: string; projectKey: string; name: string };
  testCase: { id: string; caseKey: string; name: string; nodeId: string };
  nodePath: Array<{
    id: string;
    nodeKey: string;
    name: string;
    typeKey: string;
    depth: number;
  }>;
  steps: Array<{
    id: string;
    sequenceNo: number;
    name: string;
    status: string;
    durationMs: bigint | null;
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
    requestedAt: Date;
    deadlineAt: Date;
  }>;
  comparisons: Array<
    LinkedComparisonSummary & {
      summary: JsonObject | null;
      findingsCount: number;
    }
  >;
  evidence: EvidenceMetadata[];
  documentAttempts?: DocumentRequestAttemptItem[] | undefined;
}

export interface DocumentRequestAttemptItem {
  id: string;
  documentRequestId: string;
  attemptNumber: number;
  operation: 'submit' | 'poll' | 'retrieve';
  status: 'success' | 'pending' | 'error';
  errorCode: string | null;
  occurredAt: Date;
}

export interface EventLogItem {
  id: string;
  attemptId: string;
  eventKey: string;
  eventType: string;
  safeMetadata: JsonObject;
  occurredAt: Date;
}

export interface ProjectEventLogItem extends EventLogItem {
  testCaseName: string;
  attemptNumber: number;
  exampleKey: string;
  environment: string;
}

export interface ComparisonDetail {
  id: string;
  baselineVersionId: string;
  scenarioAttemptId: string | null;
  documentRequestId: string | null;
  sourceType: string;
  sourceReference: string;
  settings: JsonObject;
  comparisonStatus: RunStatus;
  comparisonVerdict: RunVerdict | null;
  failureCode: string | null;
  summary: JsonObject | null;
  generatedArtifactId: string | null;
  reportArtifactId: string | null;
  deadlineAt: Date;
  createdAt: Date;
  finishedAt: Date | null;
  findingsTotal: number;
  findings: ComparisonFinding[];
  evidence: EvidenceMetadata[];
}

export interface ReportingStore {
  getProjectSummary(
    projectId: string,
    filter?: {
      environment?: string | undefined;
      from?: Date | undefined;
      to?: Date | undefined;
      includeArchived?: boolean | undefined;
    },
  ): Promise<ProjectSummary | null>;
  listHistory(
    projectId: string,
    filter: {
      testCaseId?: string | undefined;
      nodeId?: string | undefined;
      batchId?: string | undefined;
      environment?: string | undefined;
      automationStatus?: AttemptStatus | undefined;
      comparisonStatus?: RunStatus | undefined;
      verdict?: RunVerdict | undefined;
      from?: Date | undefined;
      to?: Date | undefined;
      limit: number;
      cursor?: { time: Date; id: string } | undefined;
    },
  ): Promise<{ items: ScenarioHistoryItem[]; nextCursor: string | null }>;
  getAttemptDetail(attemptId: string): Promise<AttemptDetail | null>;
  listAttemptEvents(
    attemptId: string,
    filter: {
      eventType?: string | undefined;
      from?: Date | undefined;
      to?: Date | undefined;
      limit: number;
      cursor?: { time: Date; id: string } | undefined;
    },
  ): Promise<{ items: EventLogItem[]; nextCursor: string | null } | null>;
  listProjectEvents(
    projectId: string,
    filter: {
      eventType?: string | undefined;
      attemptId?: string | undefined;
      limit: number;
      cursor?: { time: Date; id: string } | undefined;
    },
  ): Promise<{
    items: ProjectEventLogItem[];
    nextCursor: string | null;
  } | null>;
  getComparisonDetail(
    runId: string,
    filter?: {
      pageNo?: number | undefined;
      severity?: 'info' | 'warning' | 'error' | undefined;
      limit?: number | undefined;
      offset?: number | undefined;
    },
  ): Promise<ComparisonDetail | null>;
}

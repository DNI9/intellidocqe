import type { StoredArtifact } from './artifact-storage.js';
import type { JsonObject, RunStatus, RunVerdict } from './index.js';

export type FindingSeverity = 'info' | 'warning' | 'error';

export interface ComparisonFinding {
  sequenceNo: number;
  pageNo: number | null;
  category: string;
  severity: FindingSeverity;
  summary: string;
  details: JsonObject | null;
}

export interface ComparisonSettings {
  ignoreWhitespace: boolean;
}

export interface ComparisonResult {
  verdict: RunVerdict;
  engineVersion: string;
  summary: JsonObject;
  findings: ComparisonFinding[];
  reportJson: string;
}

export class PdfComparisonError extends Error {
  constructor(
    readonly code: 'INVALID_PDF' | 'ENCRYPTED_PDF' | 'PAGE_LIMIT_EXCEEDED',
    message?: string,
  ) {
    super(message ?? code);
    this.name = 'PdfComparisonError';
  }
}

export interface PdfComparatorPort {
  compare(
    goldenBytes: Uint8Array,
    generatedBytes: Uint8Array,
    settings: ComparisonSettings,
  ): Promise<ComparisonResult>;
}

export interface ClaimedComparisonRun {
  id: string;
  baselineVersionId: string;
  sourceReference: string;
  settings: JsonObject;
  status: RunStatus;
  deadlineAt: Date;
  createdAt: Date;
  pollAttempts: number;
  attemptCount: number;
  leaseToken: string;
  scenarioAttemptId: string | null;
  documentRequestId: string | null;
  documentRequestMode: 'fetch-only' | 'trigger-and-fetch' | null;
  documentRequestStatus:
    | 'pending'
    | 'submitted'
    | 'ready'
    | 'failed'
    | 'timed_out'
    | null;
  documentType: string | null;
  correlationId: string | null;
  payloadArtifact: StoredArtifact | null;
  generatedArtifact: StoredArtifact | null;
  goldenArtifact: StoredArtifact;
  deadlineExceeded: boolean;
}

export type TransitionOutcome = 'updated' | 'timed_out' | 'stale_lease';

export interface MarkWaitingResult {
  outcome: TransitionOutcome;
  nextPollAt: Date | null;
}

export interface ComparisonJobStore {
  claimNext(input: {
    workerId: string;
    leaseSeconds: number;
  }): Promise<ClaimedComparisonRun | null>;
  renewLease(input: {
    id: string;
    leaseToken: string;
    leaseSeconds: number;
  }): Promise<boolean>;
  releaseLease(input: { id: string; leaseToken: string }): Promise<void>;
  markDocumentSubmitted(input: {
    id: string;
    leaseToken: string;
    status: 'submitted' | 'ready';
    correlationId?: string | null | undefined;
  }): Promise<{ outcome: 'updated' | 'stale_lease' }>;
  markWaitingOrTimeout(input: {
    id: string;
    leaseToken: string;
    backoffMs: number;
    errorCode?: string | undefined;
    recordDocumentAttempt?:
      | {
          operation: 'submit' | 'poll' | 'retrieve';
          status: 'pending' | 'error';
          errorCode?: string;
        }
      | undefined;
    eventType?: string | undefined;
    eventKey?: string | undefined;
  }): Promise<MarkWaitingResult>;
  markRunning(input: {
    id: string;
    leaseToken: string;
    artifactId: string;
    artifact: StoredArtifact;
  }): Promise<{ outcome: 'updated' | 'stale_lease' }>;
  completeRun(input: {
    id: string;
    leaseToken: string;
    verdict: RunVerdict;
    summary: JsonObject;
    reportArtifactId: string;
    reportArtifact: StoredArtifact;
    findings: ComparisonFinding[];
    newId(): string;
  }): Promise<{ outcome: 'updated' | 'stale_lease' }>;
  markFailed(input: {
    id: string;
    leaseToken: string;
    failureCode: string;
    recordDocumentAttempt?:
      | { operation: 'submit' | 'poll' | 'retrieve'; errorCode: string }
      | undefined;
  }): Promise<{ outcome: 'updated' | 'stale_lease' }>;
  markTimedOut(input: {
    id: string;
    leaseToken: string;
    failureCode: string;
  }): Promise<{ outcome: 'updated' | 'stale_lease' }>;
}

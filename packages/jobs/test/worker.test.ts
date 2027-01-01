import { expect, it, vi } from 'vitest';
import {
  DocumentError,
  type ArtifactStoragePort,
  type ClaimedComparisonRun,
  type ComparisonJobStore,
  type DocumentAcquisitionService,
  type PdfComparatorPort,
} from '@intellidocqe/application';
import {
  computeBackoffMs,
  createComparisonWorker,
  processClaimedRun,
} from '../src/index.js';

const silentLogger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

function makeRun(
  overrides: Partial<ClaimedComparisonRun> = {},
): ClaimedComparisonRun {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    baselineVersionId: '22222222-2222-4222-8222-222222222222',
    sourceReference: 'doc-1',
    settings: { ignoreWhitespace: false },
    status: 'queued',
    deadlineAt: new Date(Date.now() + 60_000),
    createdAt: new Date(Date.now() - 1000),
    pollAttempts: 0,
    attemptCount: 1,
    leaseToken: '33333333-3333-4333-8333-333333333333',
    scenarioAttemptId: null,
    documentRequestId: null,
    documentRequestMode: null,
    documentRequestStatus: null,
    documentType: null,
    correlationId: null,
    payloadArtifact: null,
    generatedArtifact: null,
    goldenArtifact: {
      storageKey: `aa/${'a'.repeat(64)}.pdf`,
      sha256: 'a'.repeat(64),
      sizeBytes: 12n,
    },
    deadlineExceeded: false,
    ...overrides,
  };
}

function makeDeps(overrides: {
  jobStore?: Partial<ComparisonJobStore>;
  documents?: Partial<DocumentAcquisitionService>;
  storage?: Partial<ArtifactStoragePort>;
  comparator?: Partial<PdfComparatorPort>;
}) {
  const jobStore: ComparisonJobStore = {
    claimNext: vi.fn(async () => null),
    renewLease: vi.fn(async () => true),
    releaseLease: vi.fn(async () => {}),
    markDocumentSubmitted: vi.fn(async () => ({ outcome: 'updated' as const })),
    markWaitingOrTimeout: vi.fn(async () => ({
      outcome: 'updated' as const,
      nextPollAt: new Date(),
    })),
    markRunning: vi.fn(async () => ({ outcome: 'updated' as const })),
    completeRun: vi.fn(async () => ({ outcome: 'updated' as const })),
    markFailed: vi.fn(async () => ({ outcome: 'updated' as const })),
    markTimedOut: vi.fn(async () => ({ outcome: 'updated' as const })),
    ...overrides.jobStore,
  };
  const documents: DocumentAcquisitionService = {
    submit: vi.fn(async () => ({ status: 'submitted' as const })),
    status: vi.fn(async () => 'PENDING' as const),
    content: vi.fn(async () => null),
    ...overrides.documents,
  };
  const storage: ArtifactStoragePort = {
    put: vi.fn(async () => ({
      storageKey: `bb/${'b'.repeat(64)}.json`,
      sha256: 'b'.repeat(64),
      sizeBytes: 20n,
    })),
    putPdf: vi.fn(async () => ({
      storageKey: `cc/${'c'.repeat(64)}.pdf`,
      sha256: 'c'.repeat(64),
      sizeBytes: 12n,
    })),
    read: vi.fn(async () => Buffer.from('%PDF-1.4\nhello')),
    exists: vi.fn(async () => true),
    delete: vi.fn(async () => {}),
    cleanupOrphans: vi.fn(async () => ({
      removedTempFiles: [],
      removedOrphanFiles: [],
    })),
    ...overrides.storage,
  };
  const comparator: PdfComparatorPort = {
    compare: vi.fn(async () => ({
      verdict: 'match' as const,
      engineVersion: 'mvp-text-v1',
      summary: { verdict: 'match' },
      findings: [],
      reportJson: '{"verdict":"match"}',
    })),
    ...overrides.comparator,
  };
  return {
    jobStore,
    documents,
    storage,
    comparator,
    logger: silentLogger,
    newId: () => '44444444-4444-4444-8444-444444444444',
    leaseSeconds: 60,
    pollIntervalMs: 500,
    maxPollBackoffMs: 5000,
    maxCrashAttempts: 5,
  };
}

it('computes bounded exponential backoff', () => {
  expect(computeBackoffMs(0, 500, 5000)).toBe(500);
  expect(computeBackoffMs(1, 500, 5000)).toBe(1000);
  expect(computeBackoffMs(2, 500, 5000)).toBe(2000);
  expect(computeBackoffMs(10, 500, 5000)).toBe(5000);
});

it('handles deadline timeout, max crash attempts, pending source, invalid PDF and transient storage failure', async () => {
  const timedOutDeps = makeDeps({});
  expect(
    await processClaimedRun(makeRun({ deadlineExceeded: true }), timedOutDeps),
  ).toBe('timed_out');
  expect(timedOutDeps.jobStore.markTimedOut).toHaveBeenCalled();

  const poisonDeps = makeDeps({});
  expect(
    await processClaimedRun(makeRun({ attemptCount: 6 }), poisonDeps),
  ).toBe('failed');
  expect(poisonDeps.jobStore.markFailed).toHaveBeenCalledWith(
    expect.objectContaining({ failureCode: 'MAX_ATTEMPTS_EXCEEDED' }),
  );

  const pendingDeps = makeDeps({});
  expect(await processClaimedRun(makeRun(), pendingDeps)).toBe('waiting');
  expect(pendingDeps.jobStore.markWaitingOrTimeout).toHaveBeenCalled();

  const invalidDeps = makeDeps({
    documents: {
      content: vi.fn(async () => {
        throw new DocumentError('INVALID_PDF');
      }),
    },
  });
  expect(await processClaimedRun(makeRun(), invalidDeps)).toBe('failed');
  expect(invalidDeps.jobStore.markFailed).toHaveBeenCalledWith(
    expect.objectContaining({ failureCode: 'INVALID_PDF' }),
  );

  const transientStorageDeps = makeDeps({
    documents: { content: vi.fn(async () => Buffer.from('%PDF-1.4\nok')) },
    storage: {
      putPdf: vi.fn(async () => {
        throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
      }),
    },
  });
  expect(await processClaimedRun(makeRun(), transientStorageDeps)).toBe(
    'waiting',
  );
  expect(
    transientStorageDeps.jobStore.markWaitingOrTimeout,
  ).toHaveBeenCalledWith(
    expect.objectContaining({ errorCode: 'STORAGE_UNAVAILABLE' }),
  );
});

it('skips source retrieval on crash recovery when generatedArtifact already exists and does not delete artifact on stale lease', async () => {
  const existingArtifact = {
    storageKey: `dd/${'d'.repeat(64)}.pdf`,
    sha256: 'd'.repeat(64),
    sizeBytes: 12n,
  };
  const recoveryDeps = makeDeps({});
  const outcome = await processClaimedRun(
    makeRun({ status: 'running', generatedArtifact: existingArtifact }),
    recoveryDeps,
  );
  expect(outcome).toBe('completed');
  expect(recoveryDeps.documents.content).not.toHaveBeenCalled();
  expect(recoveryDeps.jobStore.completeRun).toHaveBeenCalled();

  const staleDeps = makeDeps({
    documents: { content: vi.fn(async () => Buffer.from('%PDF-1.4\nok')) },
    jobStore: {
      markRunning: vi.fn(async () => ({ outcome: 'stale_lease' as const })),
    },
  });
  expect(await processClaimedRun(makeRun(), staleDeps)).toBe('stale_lease');
  expect(staleDeps.storage.delete).not.toHaveBeenCalled();
});

it('releases active leases when stopping after shutdown timeout', async () => {
  let claimedOnce = false;
  const releaseLease = vi.fn(async () => {});
  const deps = makeDeps({
    jobStore: {
      claimNext: vi.fn(async () => {
        if (claimedOnce) return null;
        claimedOnce = true;
        return makeRun();
      }),
      releaseLease,
    },
    documents: {
      content: vi.fn(
        () => new Promise<Uint8Array | null>(() => {}), // hang indefinitely
      ),
    },
  });
  const worker = createComparisonWorker({
    ...deps,
    options: {
      workerId: 'w-test',
      leaseSeconds: 60,
      pollIntervalMs: 50,
      maxPollBackoffMs: 1000,
      maxCrashAttempts: 5,
      concurrency: 1,
      shutdownTimeoutMs: 50,
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 25));
  await worker.stop();
  expect(releaseLease).toHaveBeenCalledTimes(1);
});

it('submits pending trigger-and-fetch requests with stored payload artifact before polling', async () => {
  const payloadArtifact = {
    storageKey: `ee/${'e'.repeat(64)}.json`,
    sha256: 'e'.repeat(64),
    sizeBytes: 21n,
  };
  const submit = vi.fn(async () => ({
    status: 'submitted' as const,
    correlationId: 'corr-42',
  }));
  const markDocumentSubmitted = vi.fn(async () => ({
    outcome: 'updated' as const,
  }));
  const deps = makeDeps({
    documents: { submit, content: vi.fn(async () => null) },
    jobStore: { markDocumentSubmitted },
    storage: {
      read: vi.fn(async () => Buffer.from('{"invoiceId":"INV-1"}')),
    },
  });
  const outcome = await processClaimedRun(
    makeRun({
      scenarioAttemptId: '55555555-5555-4555-8555-555555555555',
      documentRequestId: '66666666-6666-4666-8666-666666666666',
      documentRequestMode: 'trigger-and-fetch',
      documentRequestStatus: 'pending',
      documentType: 'invoice',
      correlationId: 'corr-1',
      payloadArtifact,
    }),
    deps,
  );
  expect(outcome).toBe('waiting');
  expect(submit).toHaveBeenCalledWith({
    documentId: 'doc-1',
    documentType: 'invoice',
    correlationId: 'corr-1',
    payload: { invoiceId: 'INV-1' },
  });
  expect(markDocumentSubmitted).toHaveBeenCalledWith(
    expect.objectContaining({
      status: 'submitted',
      correlationId: 'corr-42',
    }),
  );
});

it('throttles document.waiting execution events to poll 0 and every 5th poll', async () => {
  const markWaitingOrTimeout = vi.fn<
    ComparisonJobStore['markWaitingOrTimeout']
  >(async () => ({
    outcome: 'updated' as const,
    nextPollAt: new Date(),
  }));
  const deps = makeDeps({ jobStore: { markWaitingOrTimeout } });

  await processClaimedRun(makeRun({ pollAttempts: 0 }), deps);
  await processClaimedRun(makeRun({ pollAttempts: 1 }), deps);
  await processClaimedRun(makeRun({ pollAttempts: 4 }), deps);

  const calls = markWaitingOrTimeout.mock.calls.map((c) => c[0]);
  expect(calls[0]?.eventType).toBe('document.waiting');
  expect(calls[0]?.eventKey).toContain(':waiting:0');
  expect(calls[1]?.eventType).toBeUndefined();
  expect(calls[2]?.eventType).toBe('document.waiting');
  expect(calls[2]?.eventKey).toContain(':waiting:4');
});

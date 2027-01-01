import {
  DocumentError,
  PdfComparisonError,
  type ArtifactStoragePort,
  type ClaimedComparisonRun,
  type ComparisonJobStore,
  type ComparisonSettings,
  type DocumentAcquisitionService,
  type JsonObject,
  type PdfComparatorPort,
} from '@intellidocqe/application';

export interface JobLogger {
  info(context: Record<string, unknown>, message: string): void;
  warn(context: Record<string, unknown>, message: string): void;
  error(context: Record<string, unknown>, message: string): void;
}

export interface WorkerJobOptions {
  workerId: string;
  leaseSeconds: number;
  pollIntervalMs: number;
  maxPollBackoffMs: number;
  maxCrashAttempts: number;
  concurrency: number;
  shutdownTimeoutMs: number;
}

export interface WorkerJobDependencies {
  jobStore: ComparisonJobStore;
  documents: DocumentAcquisitionService;
  storage: ArtifactStoragePort;
  comparator: PdfComparatorPort;
  logger: JobLogger;
  newId(): string;
  options: WorkerJobOptions;
}

const TRANSIENT_FS_CODES = new Set([
  'ENOSPC',
  'EIO',
  'EBUSY',
  'EMFILE',
  'ENFILE',
  'EAGAIN',
  'ETIMEDOUT',
]);

function errorCode(error: unknown): string | undefined {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    return typeof error.code === 'string' ? error.code : undefined;
  }
  return undefined;
}

export function isTransientStorageError(error: unknown): boolean {
  const code = errorCode(error);
  return code !== undefined && TRANSIENT_FS_CODES.has(code);
}

export function computeBackoffMs(
  pollAttempts: number,
  baseMs: number,
  maxMs: number,
): number {
  const exponent = Math.min(Math.max(pollAttempts, 0), 10);
  return Math.min(maxMs, baseMs * 2 ** exponent);
}

function readComparisonSettings(
  settings: Record<string, unknown>,
): ComparisonSettings {
  return {
    ignoreWhitespace: settings['ignoreWhitespace'] === true,
  };
}

function classifyReadError(
  error: unknown,
  prefix: 'BASELINE' | 'GENERATED',
): string {
  const code = errorCode(error);
  if (code === 'ENOENT') return `${prefix}_ARTIFACT_MISSING`;
  if (error instanceof Error && /integrity|regular file/i.test(error.message)) {
    return `${prefix}_INTEGRITY_ERROR`;
  }
  return `${prefix}_STORAGE_ERROR`;
}

export async function processClaimedRun(
  run: ClaimedComparisonRun,
  deps: Pick<
    WorkerJobDependencies,
    'jobStore' | 'documents' | 'storage' | 'comparator' | 'logger' | 'newId'
  > & {
    leaseSeconds: number;
    pollIntervalMs: number;
    maxPollBackoffMs: number;
    maxCrashAttempts: number;
  },
): Promise<
  'completed' | 'waiting' | 'failed' | 'timed_out' | 'stale_lease' | 'deferred'
> {
  if (run.deadlineExceeded) {
    const res = await deps.jobStore.markTimedOut({
      id: run.id,
      leaseToken: run.leaseToken,
      failureCode: 'DEADLINE_EXCEEDED',
    });
    return res.outcome === 'updated' ? 'timed_out' : 'stale_lease';
  }

  if (run.attemptCount > deps.maxCrashAttempts) {
    const res = await deps.jobStore.markFailed({
      id: run.id,
      leaseToken: run.leaseToken,
      failureCode: 'MAX_ATTEMPTS_EXCEEDED',
      recordDocumentAttempt: run.generatedArtifact
        ? undefined
        : { operation: 'retrieve', errorCode: 'MAX_ATTEMPTS_EXCEEDED' },
    });
    return res.outcome === 'updated' ? 'failed' : 'stale_lease';
  }

  // Heartbeat lease renewal keeps slow PDF parses from losing ownership.
  const renewIntervalMs = Math.max(
    1000,
    Math.floor((deps.leaseSeconds * 1000) / 3),
  );
  let leaseLost = false;
  const heartbeat = setInterval(() => {
    void deps.jobStore
      .renewLease({
        id: run.id,
        leaseToken: run.leaseToken,
        leaseSeconds: deps.leaseSeconds,
      })
      .then((ok) => {
        if (!ok) leaseLost = true;
      })
      .catch((error: unknown) => {
        deps.logger.warn(
          { runId: run.id, err: error },
          'failed to renew worker lease',
        );
      });
  }, renewIntervalMs);
  heartbeat.unref?.();

  try {
    let generatedArtifact = run.generatedArtifact;
    const backoffMs = computeBackoffMs(
      run.pollAttempts,
      deps.pollIntervalMs,
      deps.maxPollBackoffMs,
    );

    if (!generatedArtifact) {
      if (
        run.documentRequestId &&
        run.documentRequestMode === 'trigger-and-fetch' &&
        run.documentRequestStatus === 'pending'
      ) {
        let payload: JsonObject | null = null;
        if (run.payloadArtifact) {
          try {
            const payloadBytes = await deps.storage.read(run.payloadArtifact);
            const parsed: unknown = JSON.parse(
              Buffer.from(payloadBytes).toString('utf8'),
            );
            if (
              parsed &&
              typeof parsed === 'object' &&
              !Array.isArray(parsed)
            ) {
              payload = parsed as JsonObject;
            }
          } catch (error) {
            deps.logger.warn(
              { runId: run.id, err: error },
              'failed to read stored document generation payload',
            );
            const failed = await deps.jobStore.markFailed({
              id: run.id,
              leaseToken: run.leaseToken,
              failureCode: 'PAYLOAD_READ_ERROR',
              recordDocumentAttempt: {
                operation: 'submit',
                errorCode: 'PAYLOAD_READ_ERROR',
              },
            });
            return failed.outcome === 'updated' ? 'failed' : 'stale_lease';
          }
        }
        try {
          const submitted = await deps.documents.submit({
            documentId: run.sourceReference,
            documentType: run.documentType ?? 'document',
            correlationId: run.correlationId,
            payload,
          });
          const marked = await deps.jobStore.markDocumentSubmitted({
            id: run.id,
            leaseToken: run.leaseToken,
            status: submitted.status,
            correlationId: submitted.correlationId ?? run.correlationId,
          });
          if (marked.outcome === 'stale_lease') return 'stale_lease';
        } catch (error) {
          if (error instanceof DocumentError && error.code !== 'UNAVAILABLE') {
            const failed = await deps.jobStore.markFailed({
              id: run.id,
              leaseToken: run.leaseToken,
              failureCode: error.code,
              recordDocumentAttempt: {
                operation: 'submit',
                errorCode: error.code,
              },
            });
            return failed.outcome === 'updated' ? 'failed' : 'stale_lease';
          }
          const waited = await deps.jobStore.markWaitingOrTimeout({
            id: run.id,
            leaseToken: run.leaseToken,
            backoffMs,
            errorCode: 'SOURCE_UNAVAILABLE',
            recordDocumentAttempt: {
              operation: 'submit',
              status: 'error',
              errorCode: 'SOURCE_UNAVAILABLE',
            },
            eventType: 'document.submit_retry',
            eventKey: `worker:${run.id}:submit_retry:${run.pollAttempts}`,
          });
          return waited.outcome === 'updated' ? 'waiting' : waited.outcome;
        }
      }

      let bytes: Uint8Array | null;
      try {
        bytes = await deps.documents.content(run.sourceReference);
      } catch (error) {
        if (error instanceof DocumentError) {
          if (error.code === 'UNAVAILABLE') {
            const waited = await deps.jobStore.markWaitingOrTimeout({
              id: run.id,
              leaseToken: run.leaseToken,
              backoffMs,
              errorCode: 'SOURCE_UNAVAILABLE',
              recordDocumentAttempt: {
                operation: 'retrieve',
                status: 'error',
                errorCode: 'SOURCE_UNAVAILABLE',
              },
              eventType: 'document.waiting',
              eventKey: `worker:${run.id}:source_unavailable:${run.pollAttempts}`,
            });
            return waited.outcome === 'updated' ? 'waiting' : waited.outcome;
          }
          const failed = await deps.jobStore.markFailed({
            id: run.id,
            leaseToken: run.leaseToken,
            failureCode: error.code,
            recordDocumentAttempt: {
              operation: 'retrieve',
              errorCode: error.code,
            },
          });
          return failed.outcome === 'updated' ? 'failed' : 'stale_lease';
        }
        const waited = await deps.jobStore.markWaitingOrTimeout({
          id: run.id,
          leaseToken: run.leaseToken,
          backoffMs,
          errorCode: 'SOURCE_UNAVAILABLE',
          recordDocumentAttempt: {
            operation: 'retrieve',
            status: 'error',
            errorCode: 'SOURCE_UNAVAILABLE',
          },
          eventType: 'document.waiting',
          eventKey: `worker:${run.id}:source_unavailable:${run.pollAttempts}`,
        });
        return waited.outcome === 'updated' ? 'waiting' : waited.outcome;
      }

      if (bytes === null) {
        const shouldEmitWaiting =
          run.pollAttempts === 0 || (run.pollAttempts + 1) % 5 === 0;
        const waited = await deps.jobStore.markWaitingOrTimeout({
          id: run.id,
          leaseToken: run.leaseToken,
          backoffMs,
          recordDocumentAttempt: {
            operation: 'poll',
            status: 'pending',
          },
          ...(shouldEmitWaiting
            ? {
                eventType: 'document.waiting',
                eventKey: `worker:${run.id}:waiting:${run.pollAttempts}`,
              }
            : {}),
        });
        return waited.outcome === 'updated' ? 'waiting' : waited.outcome;
      }

      try {
        generatedArtifact = await deps.storage.putPdf(bytes);
      } catch (error) {
        if (isTransientStorageError(error)) {
          const waited = await deps.jobStore.markWaitingOrTimeout({
            id: run.id,
            leaseToken: run.leaseToken,
            backoffMs,
            errorCode: 'STORAGE_UNAVAILABLE',
            recordDocumentAttempt: {
              operation: 'retrieve',
              status: 'error',
              errorCode: 'STORAGE_UNAVAILABLE',
            },
          });
          return waited.outcome === 'updated' ? 'waiting' : waited.outcome;
        }
        const failed = await deps.jobStore.markFailed({
          id: run.id,
          leaseToken: run.leaseToken,
          failureCode: 'STORAGE_INTEGRITY_ERROR',
          recordDocumentAttempt: {
            operation: 'retrieve',
            errorCode: 'STORAGE_INTEGRITY_ERROR',
          },
        });
        return failed.outcome === 'updated' ? 'failed' : 'stale_lease';
      }

      const running = await deps.jobStore.markRunning({
        id: run.id,
        leaseToken: run.leaseToken,
        artifactId: deps.newId(),
        artifact: generatedArtifact,
      });
      if (running.outcome === 'stale_lease') {
        // Content-addressed PDF is immutable; leave it on disk for the winning worker or orphan sweep.
        return 'stale_lease';
      }
    }

    if (leaseLost) return 'stale_lease';

    let goldenBytes: Uint8Array;
    try {
      goldenBytes = await deps.storage.read(run.goldenArtifact);
    } catch (error) {
      if (isTransientStorageError(error)) {
        await deps.jobStore.releaseLease({
          id: run.id,
          leaseToken: run.leaseToken,
        });
        return 'deferred';
      }
      const failed = await deps.jobStore.markFailed({
        id: run.id,
        leaseToken: run.leaseToken,
        failureCode: classifyReadError(error, 'BASELINE'),
      });
      return failed.outcome === 'updated' ? 'failed' : 'stale_lease';
    }

    let generatedBytes: Uint8Array;
    try {
      generatedBytes = await deps.storage.read(generatedArtifact);
    } catch (error) {
      if (isTransientStorageError(error)) {
        await deps.jobStore.releaseLease({
          id: run.id,
          leaseToken: run.leaseToken,
        });
        return 'deferred';
      }
      const failed = await deps.jobStore.markFailed({
        id: run.id,
        leaseToken: run.leaseToken,
        failureCode: classifyReadError(error, 'GENERATED'),
      });
      return failed.outcome === 'updated' ? 'failed' : 'stale_lease';
    }

    let comparison;
    try {
      comparison = await deps.comparator.compare(
        goldenBytes,
        generatedBytes,
        readComparisonSettings(run.settings),
      );
    } catch (error) {
      const code =
        error instanceof PdfComparisonError ? error.code : 'COMPARISON_ERROR';
      const failed = await deps.jobStore.markFailed({
        id: run.id,
        leaseToken: run.leaseToken,
        failureCode: code,
      });
      return failed.outcome === 'updated' ? 'failed' : 'stale_lease';
    }

    let reportArtifact;
    try {
      reportArtifact = await deps.storage.put(
        'report',
        Buffer.from(comparison.reportJson, 'utf8'),
      );
    } catch (error) {
      if (isTransientStorageError(error)) {
        await deps.jobStore.releaseLease({
          id: run.id,
          leaseToken: run.leaseToken,
        });
        return 'deferred';
      }
      const failed = await deps.jobStore.markFailed({
        id: run.id,
        leaseToken: run.leaseToken,
        failureCode: 'STORAGE_INTEGRITY_ERROR',
      });
      return failed.outcome === 'updated' ? 'failed' : 'stale_lease';
    }

    const completed = await deps.jobStore.completeRun({
      id: run.id,
      leaseToken: run.leaseToken,
      verdict: comparison.verdict,
      summary: comparison.summary,
      reportArtifactId: deps.newId(),
      reportArtifact,
      findings: comparison.findings,
      newId: deps.newId,
    });
    if (completed.outcome === 'stale_lease') return 'stale_lease';
    deps.logger.info(
      { runId: run.id, verdict: comparison.verdict },
      'comparison run completed',
    );
    return 'completed';
  } finally {
    clearInterval(heartbeat);
  }
}

export function createComparisonWorker(deps: WorkerJobDependencies) {
  let stopped = false;
  const activeLeases = new Map<string, string>();
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const loops: Array<Promise<void>> = [];

  function sleep(ms: number): Promise<void> {
    if (stopped) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        resolve();
      }, ms);
      timers.add(timer);
    });
  }

  async function runLoop(): Promise<void> {
    while (!stopped) {
      try {
        const claimed = await deps.jobStore.claimNext({
          workerId: deps.options.workerId,
          leaseSeconds: deps.options.leaseSeconds,
        });
        if (!claimed) {
          await sleep(deps.options.pollIntervalMs);
          continue;
        }
        activeLeases.set(claimed.id, claimed.leaseToken);
        try {
          const outcome = await processClaimedRun(claimed, {
            jobStore: deps.jobStore,
            documents: deps.documents,
            storage: deps.storage,
            comparator: deps.comparator,
            logger: deps.logger,
            newId: deps.newId,
            leaseSeconds: deps.options.leaseSeconds,
            pollIntervalMs: deps.options.pollIntervalMs,
            maxPollBackoffMs: deps.options.maxPollBackoffMs,
            maxCrashAttempts: deps.options.maxCrashAttempts,
          });
          if (outcome === 'deferred') {
            await sleep(deps.options.pollIntervalMs);
          }
        } catch (error) {
          deps.logger.error(
            { runId: claimed.id, err: error },
            'worker job execution failed unexpectedly',
          );
          await deps.jobStore
            .releaseLease({ id: claimed.id, leaseToken: claimed.leaseToken })
            .catch(() => {});
          await sleep(deps.options.pollIntervalMs);
        } finally {
          activeLeases.delete(claimed.id);
        }
      } catch (error) {
        deps.logger.error({ err: error }, 'worker claim loop error');
        await sleep(deps.options.pollIntervalMs);
      }
    }
  }

  for (let i = 0; i < deps.options.concurrency; i += 1) {
    loops.push(runLoop());
  }

  return {
    async stop(): Promise<void> {
      if (stopped) return;
      stopped = true;
      for (const timer of timers) {
        clearTimeout(timer);
      }
      timers.clear();

      const waitAll = Promise.allSettled(loops);
      let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        waitAll,
        new Promise<void>((resolve) => {
          timeoutHandle = setTimeout(resolve, deps.options.shutdownTimeoutMs);
          timeoutHandle.unref?.();
        }),
      ]);
      if (timeoutHandle) clearTimeout(timeoutHandle);

      // Release any leases still held after shutdown timeout so another worker recovers immediately.
      await Promise.allSettled(
        [...activeLeases.entries()].map(([id, leaseToken]) =>
          deps.jobStore.releaseLease({ id, leaseToken }),
        ),
      );
      activeLeases.clear();
    },
  };
}

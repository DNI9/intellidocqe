import type {
  ArtifactStoragePort,
  AttemptDetail,
  ComparisonDetail,
  EvidenceMetadata,
  ReportingStore,
  ScenarioHistoryItem,
} from '@intellidocqe/application';
import {
  attemptEventsQuerySchema,
  comparisonFindingsQuerySchema,
  projectEventsQuerySchema,
  projectSummaryQuerySchema,
  reportHistoryQuerySchema,
  uuidSchema,
} from '@intellidocqe/contracts';
import type { MvpStore } from '@intellidocqe/persistence';
import { Router } from 'express';
import { decodeTimeIdCursor, sendEvidenceDownload } from './evidence-http.js';

function serializeEvidence(item: EvidenceMetadata) {
  return {
    ...item,
    sizeBytes: String(item.sizeBytes),
  };
}

function serializeHistoryItem(item: ScenarioHistoryItem) {
  return {
    ...item,
    durationMs: item.durationMs === null ? null : String(item.durationMs),
  };
}

function serializeAttemptDetail(detail: AttemptDetail) {
  return {
    ...detail,
    durationMs: detail.durationMs === null ? null : String(detail.durationMs),
    steps: detail.steps.map((step) => ({
      ...step,
      durationMs: step.durationMs === null ? null : String(step.durationMs),
    })),
    evidence: detail.evidence.map(serializeEvidence),
  };
}

function serializeComparisonDetail(detail: ComparisonDetail) {
  return {
    ...detail,
    evidence: detail.evidence.map(serializeEvidence),
  };
}

function parseDateRange(
  from: string | undefined,
  to: string | undefined,
): { from: Date | undefined; to: Date | undefined } | null {
  const fromDate = from ? new Date(from) : undefined;
  const toDate = to ? new Date(to) : undefined;
  if (fromDate && toDate && fromDate.getTime() > toDate.getTime()) return null;
  return { from: fromDate, to: toDate };
}

export function createReportingRouter(
  reports: ReportingStore,
  mvp?: MvpStore,
  storage?: ArtifactStoragePort,
) {
  const router = Router();

  router.get('/projects/:projectId/summary', async (req, res) => {
    const projectId = uuidSchema.safeParse(req.params['projectId']);
    if (!projectId.success) {
      res.status(400).json({ code: 'INVALID_PROJECT_ID' });
      return;
    }
    const parsed = projectSummaryQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: 'INVALID_QUERY' });
      return;
    }
    const range = parseDateRange(parsed.data.from, parsed.data.to);
    if (!range) {
      res.status(400).json({ code: 'INVALID_DATE_RANGE' });
      return;
    }
    try {
      const summary = await reports.getProjectSummary(projectId.data, {
        environment: parsed.data.environment,
        from: range.from,
        to: range.to,
        includeArchived:
          parsed.data.includeArchived === undefined
            ? undefined
            : parsed.data.includeArchived === 'true',
      });
      if (!summary) {
        res.status(404).json({ code: 'NOT_FOUND' });
        return;
      }
      res.json(summary);
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  router.get('/projects/:projectId/history', async (req, res) => {
    const projectId = uuidSchema.safeParse(req.params['projectId']);
    if (!projectId.success) {
      res.status(400).json({ code: 'INVALID_PROJECT_ID' });
      return;
    }
    const parsed = reportHistoryQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: 'INVALID_QUERY' });
      return;
    }
    const range = parseDateRange(parsed.data.from, parsed.data.to);
    if (!range) {
      res.status(400).json({ code: 'INVALID_DATE_RANGE' });
      return;
    }
    let cursor: { time: Date; id: string } | undefined;
    if (parsed.data.cursor) {
      const decoded = decodeTimeIdCursor(parsed.data.cursor);
      if (!decoded) {
        res.status(400).json({ code: 'INVALID_CURSOR' });
        return;
      }
      cursor = decoded;
    }
    try {
      const page = await reports.listHistory(projectId.data, {
        testCaseId: parsed.data.testCaseId,
        nodeId: parsed.data.nodeId,
        batchId: parsed.data.batchId,
        environment: parsed.data.environment,
        automationStatus: parsed.data.automationStatus,
        comparisonStatus: parsed.data.comparisonStatus,
        verdict: parsed.data.verdict,
        from: range.from,
        to: range.to,
        limit: parsed.data.limit,
        cursor,
      });
      res.json({
        items: page.items.map(serializeHistoryItem),
        nextCursor: page.nextCursor,
      });
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  router.get('/attempts/:attemptId', async (req, res) => {
    const attemptId = uuidSchema.safeParse(req.params['attemptId']);
    if (!attemptId.success) {
      res.status(400).json({ code: 'INVALID_ATTEMPT_ID' });
      return;
    }
    try {
      const detail = await reports.getAttemptDetail(attemptId.data);
      if (!detail) {
        res.status(404).json({ code: 'NOT_FOUND' });
        return;
      }
      res.json(serializeAttemptDetail(detail));
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  router.get('/attempts/:attemptId/events', async (req, res) => {
    const attemptId = uuidSchema.safeParse(req.params['attemptId']);
    if (!attemptId.success) {
      res.status(400).json({ code: 'INVALID_ATTEMPT_ID' });
      return;
    }
    const parsed = attemptEventsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: 'INVALID_QUERY' });
      return;
    }
    const range = parseDateRange(parsed.data.from, parsed.data.to);
    if (!range) {
      res.status(400).json({ code: 'INVALID_DATE_RANGE' });
      return;
    }
    let cursor: { time: Date; id: string } | undefined;
    if (parsed.data.cursor) {
      const decoded = decodeTimeIdCursor(parsed.data.cursor);
      if (!decoded) {
        res.status(400).json({ code: 'INVALID_CURSOR' });
        return;
      }
      cursor = decoded;
    }
    try {
      const page = await reports.listAttemptEvents(attemptId.data, {
        eventType: parsed.data.eventType,
        from: range.from,
        to: range.to,
        limit: parsed.data.limit,
        cursor,
      });
      if (!page) {
        res.status(404).json({ code: 'NOT_FOUND' });
        return;
      }
      res.json(page);
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  router.get('/projects/:projectId/events', async (req, res) => {
    const projectId = uuidSchema.safeParse(req.params['projectId']);
    if (!projectId.success) {
      res.status(400).json({ code: 'INVALID_PROJECT_ID' });
      return;
    }
    const parsed = projectEventsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: 'INVALID_QUERY' });
      return;
    }
    let cursor: { time: Date; id: string } | undefined;
    if (parsed.data.cursor) {
      const decoded = decodeTimeIdCursor(parsed.data.cursor);
      if (!decoded) {
        res.status(400).json({ code: 'INVALID_CURSOR' });
        return;
      }
      cursor = decoded;
    }
    try {
      const page = await reports.listProjectEvents(projectId.data, {
        eventType: parsed.data.eventType,
        attemptId: parsed.data.attemptId,
        limit: parsed.data.limit,
        cursor,
      });
      if (!page) {
        res.status(404).json({ code: 'NOT_FOUND' });
        return;
      }
      res.json(page);
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  function openSseStream<T>(
    req: Parameters<Parameters<typeof router.get>[1]>[0],
    res: Parameters<Parameters<typeof router.get>[1]>[1],
    options: {
      event: string;
      initial: T;
      signature: (value: T) => string;
      serialize: (value: T) => unknown;
      fetchNext: () => Promise<T | null>;
    },
  ): void {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setTimeout(0);
    res.flushHeaders();

    let closed = false;
    let inFlight = false;
    let lastSignature = '';

    const tick = async () => {
      if (closed || inFlight || res.destroyed || res.writableEnded) return;
      inFlight = true;
      try {
        const next = await options.fetchNext();
        if (!next || closed) return;
        emitIfChanged(next);
      } catch {
        // Keep stream open across transient read errors.
      } finally {
        inFlight = false;
      }
    };

    const pollTimer = setInterval(() => void tick(), 1500);
    const pingTimer = setInterval(() => {
      safeWrite(': ping\n\n');
    }, 15_000);
    pollTimer.unref?.();
    pingTimer.unref?.();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(pollTimer);
      clearInterval(pingTimer);
    };

    const safeWrite = (chunk: string): boolean => {
      if (closed || res.destroyed || res.writableEnded) {
        cleanup();
        return false;
      }
      try {
        res.write(chunk);
        return true;
      } catch {
        cleanup();
        return false;
      }
    };

    const emitIfChanged = (value: T) => {
      const sig = options.signature(value);
      if (sig === lastSignature) return;
      lastSignature = sig;
      safeWrite(
        `event: ${options.event}\ndata: ${JSON.stringify(options.serialize(value))}\n\n`,
      );
    };

    req.on('close', cleanup);
    req.on('error', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);

    emitIfChanged(options.initial);
  }

  // SSE stream: pushes updated project counts & activity whenever state changes.
  router.get('/projects/:projectId/stream', async (req, res) => {
    const projectId = uuidSchema.safeParse(req.params['projectId']);
    if (!projectId.success) {
      res.status(400).json({ code: 'INVALID_PROJECT_ID' });
      return;
    }

    const loadSnapshot = async () => {
      const summary = await reports.getProjectSummary(projectId.data);
      if (!summary) return null;
      const eventsPage = await reports.listProjectEvents(projectId.data, {
        limit: 10,
      });
      return { summary, events: eventsPage?.items ?? [] };
    };

    let initial: Awaited<ReturnType<typeof loadSnapshot>>;
    try {
      initial = await loadSnapshot();
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
      return;
    }
    if (!initial) {
      res.status(404).json({ code: 'NOT_FOUND' });
      return;
    }

    openSseStream(req, res, {
      event: 'snapshot',
      initial,
      signature: (val) =>
        JSON.stringify({
          a: val.summary.automation,
          c: val.summary.comparison,
          e: val.events[0]?.id ?? '',
          n: val.events.length,
        }),
      serialize: (val) => val,
      fetchNext: loadSnapshot,
    });
  });

  // SSE stream: pushes updated attempt detail & logs until all checks are terminal.
  router.get('/attempts/:attemptId/stream', async (req, res) => {
    const attemptId = uuidSchema.safeParse(req.params['attemptId']);
    if (!attemptId.success) {
      res.status(400).json({ code: 'INVALID_ATTEMPT_ID' });
      return;
    }

    const loadUpdate = async () => {
      const detail = await reports.getAttemptDetail(attemptId.data);
      if (!detail) return null;
      const eventsPage = await reports.listAttemptEvents(attemptId.data, {
        limit: 100,
      });
      return { detail, events: eventsPage?.items ?? [] };
    };

    let initial: Awaited<ReturnType<typeof loadUpdate>>;
    try {
      initial = await loadUpdate();
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
      return;
    }
    if (!initial) {
      res.status(404).json({ code: 'NOT_FOUND' });
      return;
    }

    openSseStream(req, res, {
      event: 'update',
      initial,
      signature: (val) =>
        JSON.stringify({
          s: val.detail.automationStatus,
          c: val.detail.comparisons.map((c) => [
            c.id,
            c.comparisonStatus,
            c.comparisonVerdict,
            c.findingsCount,
          ]),
          d: val.detail.documentRequests.map((d) => [d.id, d.status]),
          da: val.detail.documentAttempts?.length ?? 0,
          e: val.events[0]?.id ?? '',
          ev: val.detail.evidence.length,
        }),
      serialize: (val) => ({
        detail: serializeAttemptDetail(val.detail),
        events: val.events,
      }),
      fetchNext: loadUpdate,
    });
  });

  router.get('/comparisons/:runId', async (req, res) => {
    const runId = uuidSchema.safeParse(req.params['runId']);
    if (!runId.success) {
      res.status(400).json({ code: 'INVALID_RUN_ID' });
      return;
    }
    const parsed = comparisonFindingsQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      res.status(400).json({ code: 'INVALID_QUERY' });
      return;
    }
    try {
      const detail = await reports.getComparisonDetail(runId.data, {
        pageNo: parsed.data.pageNo,
        severity: parsed.data.severity,
        limit: parsed.data.limit,
        offset: parsed.data.offset,
      });
      if (!detail) {
        res.status(404).json({ code: 'NOT_FOUND' });
        return;
      }
      res.json(serializeComparisonDetail(detail));
    } catch {
      res.status(500).json({ code: 'INTERNAL_ERROR' });
    }
  });

  if (mvp && storage) {
    const mvpStore = mvp;
    const artifactStorage = storage;
    router.get('/evidence/:evidenceId/download', (req, res) =>
      sendEvidenceDownload(
        mvpStore,
        artifactStorage,
        String(req.params['evidenceId']),
        res,
      ),
    );
  }

  return router;
}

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

import type {
  AttemptDetail,
  AttemptStatus,
  BaselineSummary,
  BaselineVersion,
  BaselineVersionCreatedResponse,
  ComparisonDetail,
  ComparisonRunResponse,
  CursorPage,
  EventLogItem,
  FindingSeverity,
  MvpRecord,
  MvpResource,
  ProjectEventLogItem,
  ProjectRow,
  ProjectSummary,
  ProjectTreeNode,
  ReadinessResponse,
  RunStatus,
  RunVerdict,
  ScenarioHistoryItem,
} from './types.js';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string | undefined;
  readonly requestId: string | undefined;

  constructor(
    status: number,
    message: string,
    code?: string,
    requestId?: string,
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.requestId = requestId;
  }
}

export function buildQuery(
  params: Record<string, string | number | boolean | undefined | null>,
): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    sp.set(key, String(value));
  }
  const qs = sp.toString();
  return qs ? `?${qs}` : '';
}

export function parseErrorPayload(
  status: number,
  statusText: string,
  text: string,
): ApiError {
  if (text) {
    try {
      const json = JSON.parse(text) as Record<string, unknown>;
      const code = typeof json['code'] === 'string' ? json['code'] : undefined;
      const requestId =
        typeof json['requestId'] === 'string' ? json['requestId'] : undefined;
      if (typeof json['error'] === 'string') {
        return new ApiError(status, json['error'], code, requestId);
      }
      if (typeof json['title'] === 'string') {
        const msg = code ? `${json['title']} (${code})` : json['title'];
        return new ApiError(status, msg, code, requestId);
      }
      if (code) {
        return new ApiError(status, code.replaceAll('_', ' '), code, requestId);
      }
    } catch {
      // Non-JSON error body; fall through to plain message.
    }
  }
  return new ApiError(status, statusText || `HTTP ${status}`);
}

const BASE = '';

async function requestJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, init);
  if (!res.ok) {
    const text = await res.text();
    throw parseErrorPayload(res.status, res.statusText, text);
  }
  return (await res.json()) as T;
}

export const api = {
  // System
  async getReadiness(): Promise<{ ok: boolean; data: ReadinessResponse }> {
    const res = await fetch(`${BASE}/ready`);
    const data = (await res.json()) as ReadinessResponse;
    return { ok: res.ok, data };
  },

  // Projects, Test Cases & Tags
  listProjects: () => requestJson<ProjectRow[]>('/api/v1/mvp/projects'),
  listResource: (resource: MvpResource, projectId?: string) =>
    requestJson<MvpRecord[]>(
      `/api/v1/mvp/${resource}${buildQuery({ projectId })}`,
    ),
  listMvpHistory: (
    resource: MvpResource,
    filter: Record<string, string | number | boolean | undefined>,
  ) =>
    requestJson<CursorPage<MvpRecord>>(
      `/api/v1/mvp/history/${resource}${buildQuery(filter)}`,
    ),
  createResource: <T = MvpRecord>(
    resource: MvpResource,
    body: Record<string, unknown>,
  ) =>
    requestJson<T>(`/api/v1/mvp/${resource}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  archiveMvpResource: (
    resource: 'projects' | 'project_nodes' | 'test_cases',
    id: string,
  ) =>
    requestJson<MvpRecord>(
      `/api/v1/mvp/${resource}/${encodeURIComponent(id)}/archive`,
      { method: 'POST' },
    ),
  getProjectTree: (projectId: string, includeArchived = false) =>
    requestJson<{ projectId: string; nodes: ProjectTreeNode[] }>(
      `/api/v1/mvp/projects/${encodeURIComponent(projectId)}/tree${buildQuery({ includeArchived })}`,
    ),

  // Approved PDFs (Baselines)
  listBaselines: (filter: {
    projectId?: string;
    documentType?: string;
    includeArchived?: boolean;
    limit?: number;
    cursor?: string;
  }) =>
    requestJson<CursorPage<BaselineSummary>>(
      `/api/v1/baselines${buildQuery(filter)}`,
    ),
  createBaseline: (body: {
    name: string;
    projectId?: string;
    documentType?: string;
  }) =>
    requestJson<BaselineSummary>('/api/v1/baselines', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
  getBaseline: (baselineId: string) =>
    requestJson<BaselineSummary>(
      `/api/v1/baselines/${encodeURIComponent(baselineId)}`,
    ),
  archiveBaseline: (baselineId: string) =>
    requestJson<BaselineSummary>(
      `/api/v1/baselines/${encodeURIComponent(baselineId)}/archive`,
      { method: 'POST' },
    ),
  listBaselineVersions: (baselineId: string) =>
    requestJson<{ items: BaselineVersion[] }>(
      `/api/v1/baselines/${encodeURIComponent(baselineId)}/versions`,
    ),
  createBaselineVersionFromArtifact: (
    baselineId: string,
    body: { artifactId: string; version?: number },
  ) =>
    requestJson<BaselineVersionCreatedResponse>(
      `/api/v1/baselines/${encodeURIComponent(baselineId)}/versions`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      },
    ),
  uploadBaselinePdf: (
    baselineId: string,
    file: File | Blob,
    version?: number,
  ) =>
    requestJson<BaselineVersionCreatedResponse>(
      `/api/v1/baselines/${encodeURIComponent(baselineId)}/versions/upload${buildQuery({ version })}`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/pdf' },
        body: file,
      },
    ),
  baselineDownloadUrl: (baselineId: string, versionId: string) =>
    `/api/v1/baselines/${encodeURIComponent(baselineId)}/versions/${encodeURIComponent(versionId)}/download`,

  // PDF Checks
  listComparisonRuns: (filter: {
    status?: RunStatus;
    limit?: number;
    cursor?: string;
  }) =>
    requestJson<CursorPage<ComparisonRunResponse>>(
      `/api/v1/comparison-runs${buildQuery(filter)}`,
    ),

  // Reporting
  getProjectSummary: (
    projectId: string,
    filter: {
      environment?: string;
      from?: string;
      to?: string;
      includeArchived?: boolean;
    } = {},
  ) =>
    requestJson<ProjectSummary>(
      `/api/v1/reports/projects/${encodeURIComponent(projectId)}/summary${buildQuery(filter)}`,
    ),
  listProjectHistory: (
    projectId: string,
    filter: {
      testCaseId?: string;
      nodeId?: string;
      batchId?: string;
      environment?: string;
      automationStatus?: AttemptStatus;
      comparisonStatus?: RunStatus;
      verdict?: RunVerdict;
      from?: string;
      to?: string;
      limit?: number;
      cursor?: string;
    } = {},
  ) =>
    requestJson<CursorPage<ScenarioHistoryItem>>(
      `/api/v1/reports/projects/${encodeURIComponent(projectId)}/history${buildQuery(filter)}`,
    ),
  getAttemptDetail: (attemptId: string) =>
    requestJson<AttemptDetail>(
      `/api/v1/reports/attempts/${encodeURIComponent(attemptId)}`,
    ),
  getComparisonDetail: (
    runId: string,
    filter: {
      pageNo?: number;
      severity?: FindingSeverity;
      limit?: number;
      offset?: number;
    } = {},
  ) =>
    requestJson<ComparisonDetail>(
      `/api/v1/reports/comparisons/${encodeURIComponent(runId)}${buildQuery(filter)}`,
    ),
  listAttemptEvents: (
    attemptId: string,
    filter: { eventType?: string; limit?: number; cursor?: string } = {},
  ) =>
    requestJson<CursorPage<EventLogItem>>(
      `/api/v1/reports/attempts/${encodeURIComponent(attemptId)}/events${buildQuery(filter)}`,
    ),
  listProjectEvents: (
    projectId: string,
    filter: {
      eventType?: string;
      attemptId?: string;
      limit?: number;
      cursor?: string;
    } = {},
  ) =>
    requestJson<CursorPage<ProjectEventLogItem>>(
      `/api/v1/reports/projects/${encodeURIComponent(projectId)}/events${buildQuery(filter)}`,
    ),
  subscribeProjectStream: (
    projectId: string,
    handlers: {
      onSnapshot: (data: {
        summary: ProjectSummary;
        events: ProjectEventLogItem[];
      }) => void;
      onOpen?: () => void;
      onError?: () => void;
    },
  ): (() => void) => {
    if (typeof EventSource === 'undefined') {
      handlers.onError?.();
      return () => undefined;
    }
    const es = new EventSource(
      `${BASE}/api/v1/reports/projects/${encodeURIComponent(projectId)}/stream`,
    );
    es.addEventListener('open', () => handlers.onOpen?.());
    es.addEventListener('snapshot', (ev) => {
      try {
        const data = JSON.parse(String((ev as MessageEvent).data)) as {
          summary: ProjectSummary;
          events: ProjectEventLogItem[];
        };
        handlers.onSnapshot(data);
      } catch {
        // Ignore malformed SSE payload.
      }
    });
    es.addEventListener('error', () => handlers.onError?.());
    return () => es.close();
  },
  subscribeAttemptStream: (
    attemptId: string,
    handlers: {
      onUpdate: (data: {
        detail: AttemptDetail;
        events: EventLogItem[];
      }) => void;
      onOpen?: () => void;
      onError?: () => void;
    },
  ): (() => void) => {
    if (typeof EventSource === 'undefined') {
      handlers.onError?.();
      return () => undefined;
    }
    const es = new EventSource(
      `${BASE}/api/v1/reports/attempts/${encodeURIComponent(attemptId)}/stream`,
    );
    es.addEventListener('open', () => handlers.onOpen?.());
    es.addEventListener('update', (ev) => {
      try {
        const data = JSON.parse(String((ev as MessageEvent).data)) as {
          detail: AttemptDetail;
          events: EventLogItem[];
        };
        handlers.onUpdate(data);
      } catch {
        // Ignore malformed SSE payload.
      }
    });
    es.addEventListener('error', () => handlers.onError?.());
    return () => es.close();
  },
  fetchText: async (url: string): Promise<string> => {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    return res.text();
  },
};

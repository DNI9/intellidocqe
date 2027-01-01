import { FileSearch, Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api/client';
import type {
  BaselineSummary,
  BaselineVersion,
  ComparisonRunResponse,
  DocumentStatusResponse,
  RunStatus,
} from '../api/types';
import { CopyableId } from '../components/CopyableId';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { Modal } from '../components/Modal';
import { StatusPill } from '../components/StatusPill';
import { Tabs } from '../components/Tabs';
import { WorkflowRunner } from '../components/WorkflowRunner';
import { useApp } from '../context/AppContext';
import { formatDateTime } from '../lib/format';

export function RunsPage() {
  const { toast } = useApp();
  const navigate = useNavigate();

  const [tab, setTab] = useState<'runs' | 'workflow'>('runs');
  const [statusFilter, setStatusFilter] = useState<RunStatus | ''>('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [items, setItems] = useState<ComparisonRunResponse[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Local PDF checker
  const [checkDocId, setCheckDocId] = useState('');
  const [docStatus, setDocStatus] = useState<DocumentStatusResponse | null>(
    null,
  );
  const [docCheckErr, setDocCheckErr] = useState<string | null>(null);

  // New run modal
  const [createOpen, setCreateOpen] = useState(false);
  const [baselines, setBaselines] = useState<BaselineSummary[]>([]);
  const [versions, setVersions] = useState<BaselineVersion[]>([]);
  const [baselineId, setBaselineId] = useState('');
  const [baselineVersionId, setBaselineVersionId] = useState('');
  const [documentId, setDocumentId] = useState('');
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [timeoutSeconds, setTimeoutSeconds] = useState('120');
  const [idempotencyKey, setIdempotencyKey] = useState('');
  const [scenarioAttemptId, setScenarioAttemptId] = useState('');
  const [documentRequestId, setDocumentRequestId] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const loadRuns = useCallback(
    async (cursor?: string) => {
      setLoading(true);
      setError(null);
      try {
        const page = await api.listComparisonRuns({
          ...(statusFilter ? { status: statusFilter } : {}),
          limit: 25,
          ...(cursor ? { cursor } : {}),
        });
        setItems((prev) => (cursor ? [...prev, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : 'Failed to load comparison runs',
        );
      } finally {
        setLoading(false);
      }
    },
    [statusFilter],
  );

  useEffect(() => {
    void loadRuns();
  }, [loadRuns]);

  const hasActive = items.some(
    (r) =>
      r.status === 'queued' || r.status === 'waiting' || r.status === 'running',
  );

  useEffect(() => {
    if (!autoRefresh || !hasActive || tab !== 'runs') return;
    const id = setInterval(() => {
      const activeIds = items
        .filter(
          (r) =>
            r.status === 'queued' ||
            r.status === 'waiting' ||
            r.status === 'running',
        )
        .map((r) => r.id);
      if (items.length <= 25) {
        void loadRuns();
        return;
      }
      void Promise.all(
        activeIds.map((runId) => api.getComparisonRun(runId).catch(() => null)),
      ).then((updated) => {
        const byId = new Map(
          updated
            .filter((r): r is ComparisonRunResponse => r !== null)
            .map((r) => [r.id, r]),
        );
        if (byId.size === 0) return;
        setItems((prev) => prev.map((r) => byId.get(r.id) ?? r));
      });
    }, 3000);
    return () => clearInterval(id);
  }, [autoRefresh, hasActive, tab, items, loadRuns]);

  useEffect(() => {
    if (!createOpen) return;
    void api.listBaselines({ limit: 50 }).then((page) => {
      setBaselines(page.items);
      const first = page.items.find((b) => b.latestVersion) ?? page.items[0];
      if (first) setBaselineId((cur) => cur || first.id);
    });
  }, [createOpen]);

  useEffect(() => {
    if (!baselineId) {
      setVersions([]);
      setBaselineVersionId('');
      return;
    }
    void api.listBaselineVersions(baselineId).then((res) => {
      setVersions(res.items);
      setBaselineVersionId(res.items[0]?.id ?? '');
    });
  }, [baselineId]);

  async function handleSubmitRun(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const created = await api.submitComparisonRun(
        {
          baselineVersionId,
          source: { type: 'local', documentId: documentId.trim() },
          comparisonOptions: { ignoreWhitespace },
          timeoutSeconds: Number(timeoutSeconds),
          ...(scenarioAttemptId.trim()
            ? { scenarioAttemptId: scenarioAttemptId.trim() }
            : {}),
          ...(documentRequestId.trim()
            ? { documentRequestId: documentRequestId.trim() }
            : {}),
        },
        idempotencyKey.trim() || undefined,
      );
      toast(`Run queued (${created.status})`);
      setCreateOpen(false);
      navigate(`/comparisons/${created.id}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Submit failed', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCheckDoc(e: React.FormEvent) {
    e.preventDefault();
    setDocCheckErr(null);
    setDocStatus(null);
    try {
      setDocStatus(await api.getLocalDocumentStatus(checkDocId.trim()));
    } catch (err) {
      setDocCheckErr(
        err instanceof Error ? err.message : 'Could not check local document',
      );
    }
  }

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Runs & Workflow</h1>
          <p className="page-subtitle">
            Queue standalone or linked PDF comparisons, probe local PDFs, or
            drive the full ingestion lifecycle.
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadRuns()}
            disabled={loading}
          >
            <RefreshCw size={14} strokeWidth={1.75} />
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setCreateOpen(true)}
          >
            <Plus size={14} strokeWidth={1.75} />
            New comparison run
          </button>
        </div>
      </div>

      <Tabs
        label="Runs view"
        activeId={tab}
        onChange={setTab}
        items={[
          { id: 'runs', label: 'Comparison Runs', count: items.length },
          { id: 'workflow', label: 'Run Workflow (Guided)' },
        ]}
      />

      {tab === 'workflow' ? (
        <WorkflowRunner />
      ) : (
        <div className="form-stack" style={{ gap: 20 }}>
          <section className="sheet">
            <div className="sheet-header">
              <div>
                <h2 className="sheet-title">Local PDF source checker</h2>
                <p className="sheet-desc">
                  Requires LOCAL_DOCUMENT_API_ENABLED=true on loopback.
                </p>
              </div>
            </div>
            <div className="sheet-body form-stack">
              <form className="filter-bar" onSubmit={handleCheckDoc}>
                <div
                  className="field"
                  style={{ flex: '1 1 240px', maxInlineSize: 340 }}
                >
                  <label className="field-label" htmlFor="chk-doc-id">
                    Document ID
                  </label>
                  <input
                    id="chk-doc-id"
                    className="input mono"
                    value={checkDocId}
                    onChange={(e) => setCheckDocId(e.target.value)}
                    placeholder="run-123"
                    required
                  />
                </div>
                <button type="submit" className="btn btn-secondary">
                  <FileSearch size={14} />
                  Check status
                </button>
                {docStatus ? (
                  <div
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 10,
                      paddingBlockEnd: 4,
                    }}
                  >
                    <StatusPill status={docStatus.status} />
                    {docStatus.status === 'READY' ? (
                      <a
                        href={api.localDocumentContentUrl(docStatus.documentId)}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-ghost btn-sm"
                      >
                        Open PDF
                      </a>
                    ) : null}
                  </div>
                ) : null}
              </form>
              {docCheckErr ? <ErrorBanner message={docCheckErr} /> : null}
            </div>
          </section>

          <search>
            <div className="filter-bar">
              <div className="field" style={{ inlineSize: 180 }}>
                <label className="field-label" htmlFor="run-status-filter">
                  Status
                </label>
                <select
                  id="run-status-filter"
                  className="select"
                  value={statusFilter}
                  onChange={(e) =>
                    setStatusFilter(e.target.value as RunStatus | '')
                  }
                >
                  <option value="">All statuses</option>
                  <option value="queued">queued</option>
                  <option value="waiting">waiting</option>
                  <option value="running">running</option>
                  <option value="completed">completed</option>
                  <option value="failed">failed</option>
                  <option value="timed_out">timed out</option>
                </select>
              </div>
              <label className="field-inline" style={{ paddingBlockEnd: 7 }}>
                <input
                  type="checkbox"
                  className="checkbox"
                  checked={autoRefresh}
                  onChange={(e) => setAutoRefresh(e.target.checked)}
                />
                Auto-refresh active runs (3s)
              </label>
            </div>
          </search>

          {error ? (
            <ErrorBanner message={error} onRetry={() => void loadRuns()} />
          ) : null}

          <section className="sheet">
            {items.length === 0 ? (
              <EmptyState
                title="No comparison runs"
                description="Queue a standalone run or launch the guided workflow runner to compare a generated PDF against a golden baseline."
                action={
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => setCreateOpen(true)}
                  >
                    New comparison run
                  </button>
                }
              />
            ) : (
              <>
                <div
                  className="table-scroll"
                  role="region"
                  aria-label="Comparison runs table"
                  tabIndex={0}
                >
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col">Run</th>
                        <th scope="col">Source document</th>
                        <th scope="col">Status</th>
                        <th scope="col">Verdict</th>
                        <th scope="col">Failure</th>
                        <th scope="col">Baseline rev</th>
                        <th scope="col">Created</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((r) => (
                        <tr key={r.id}>
                          <td>
                            <Link
                              to={`/comparisons/${r.id}`}
                              className="row-link mono"
                            >
                              {r.id.slice(0, 8)}
                            </Link>
                          </td>
                          <td className="mono">{r.source.documentId}</td>
                          <td>
                            <StatusPill status={r.status} />
                          </td>
                          <td>
                            {r.verdict ? (
                              <StatusPill status={r.verdict} />
                            ) : (
                              <span style={{ color: 'var(--ink-muted)' }}>
                                —
                              </span>
                            )}
                          </td>
                          <td
                            className="mono"
                            style={{ fontSize: 'var(--text-xs)' }}
                          >
                            {r.failureCode ?? '—'}
                          </td>
                          <td>
                            <CopyableId value={r.baselineVersionId} />
                          </td>
                          <td
                            className="num"
                            style={{ color: 'var(--ink-secondary)' }}
                          >
                            {formatDateTime(r.createdAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {nextCursor ? (
                  <div className="table-footer">
                    <span>Showing {items.length} runs</span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void loadRuns(nextCursor)}
                      disabled={loading}
                    >
                      Load more
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </section>
        </div>
      )}

      <Modal
        open={createOpen}
        title="New comparison run"
        onClose={() => setCreateOpen(false)}
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setCreateOpen(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              form="new-run-form"
              className="btn btn-primary"
              disabled={submitting || !baselineVersionId}
            >
              {submitting ? 'Queueing…' : 'Queue run'}
            </button>
          </>
        }
      >
        <form
          id="new-run-form"
          className="form-stack"
          onSubmit={handleSubmitRun}
        >
          <div className="form-grid">
            <div className="field">
              <label className="field-label" htmlFor="nr-bl">
                Baseline
              </label>
              <select
                id="nr-bl"
                className="select"
                value={baselineId}
                onChange={(e) => setBaselineId(e.target.value)}
                required
              >
                <option value="">Select baseline…</option>
                {baselines.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="nr-bv">
                Pinned version
              </label>
              <select
                id="nr-bv"
                className="select"
                value={baselineVersionId}
                onChange={(e) => setBaselineVersionId(e.target.value)}
                required
              >
                <option value="">Select version…</option>
                {versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    v{v.version} ({v.artifact.sha256.slice(0, 8)})
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label className="field-label" htmlFor="nr-doc">
                Local document ID
              </label>
              <input
                id="nr-doc"
                className="input mono"
                value={documentId}
                onChange={(e) => setDocumentId(e.target.value)}
                placeholder="invoice-001"
                required
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="nr-to">
                Timeout (10–3600 s)
              </label>
              <input
                id="nr-to"
                className="input num"
                type="number"
                min={10}
                max={3600}
                value={timeoutSeconds}
                onChange={(e) => setTimeoutSeconds(e.target.value)}
                required
              />
            </div>
            <div className="field span-2">
              <label className="field-label" htmlFor="nr-idem">
                Idempotency-Key (optional, 8–128 chars)
              </label>
              <input
                id="nr-idem"
                className="input mono"
                value={idempotencyKey}
                onChange={(e) => setIdempotencyKey(e.target.value)}
                pattern="[A-Za-z0-9_-]{8,128}"
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="nr-att">
                Scenario attempt ID (optional)
              </label>
              <input
                id="nr-att"
                className="input mono"
                value={scenarioAttemptId}
                onChange={(e) => setScenarioAttemptId(e.target.value)}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="nr-dr">
                Document request ID (optional)
              </label>
              <input
                id="nr-dr"
                className="input mono"
                value={documentRequestId}
                onChange={(e) => setDocumentRequestId(e.target.value)}
              />
            </div>
          </div>
          <label className="field-inline">
            <input
              type="checkbox"
              className="checkbox"
              checked={ignoreWhitespace}
              onChange={(e) => setIgnoreWhitespace(e.target.checked)}
            />
            Ignore whitespace differences
          </label>
        </form>
      </Modal>
    </>
  );
}

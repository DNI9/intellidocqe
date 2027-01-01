import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api } from '../api/client';
import type {
  AttemptStatus,
  ComparisonRunResponse,
  ProjectSummary,
  RunStatus,
  RunVerdict,
  ScenarioHistoryItem,
} from '../api/types';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { StatusPill } from '../components/StatusPill';
import { Tabs } from '../components/Tabs';
import { useApp } from '../context/AppContext';
import { formatDateTime, formatDuration } from '../lib/format';

export function RunsPage() {
  const { selectedProjectId } = useApp();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const nodeId = searchParams.get('nodeId') ?? '';

  const [tab, setTab] = useState<'runs' | 'checks'>('runs');

  // Live project summary bar
  const [summary, setSummary] = useState<ProjectSummary | null>(null);
  const [liveMode, setLiveMode] = useState<'live' | 'polling'>('live');

  // Unified Test Runs (attempt history)
  const [environment, setEnvironment] = useState('');
  const [autoStatus, setAutoStatus] = useState<AttemptStatus | ''>('');
  const [verdict, setVerdict] = useState<RunVerdict | ''>('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [runs, setRuns] = useState<ScenarioHistoryItem[]>([]);
  const [runsCursor, setRunsCursor] = useState<string | null>(null);
  const [runsLoading, setRunsLoading] = useState(false);
  const [runsError, setRunsError] = useState<string | null>(null);

  // PDF Checks Only (standalone & linked comparison runs)
  const [checkStatus, setCheckStatus] = useState<RunStatus | ''>('');
  const [checks, setChecks] = useState<ComparisonRunResponse[]>([]);
  const [checksCursor, setChecksCursor] = useState<string | null>(null);
  const [checksLoading, setChecksLoading] = useState(false);
  const [checksError, setChecksError] = useState<string | null>(null);

  const loadRuns = useCallback(
    async (cursor?: string, mode: 'replace' | 'merge' = 'replace') => {
      if (!selectedProjectId) {
        setRuns([]);
        setRunsCursor(null);
        return;
      }
      if (mode === 'replace') {
        setRunsLoading(true);
        setRunsError(null);
      }
      try {
        const fromIso = fromDate ? `${fromDate}T00:00:00.000Z` : undefined;
        const toIso = toDate ? `${toDate}T23:59:59.999Z` : undefined;
        const page = await api.listProjectHistory(selectedProjectId, {
          ...(nodeId ? { nodeId } : {}),
          ...(environment.trim() ? { environment: environment.trim() } : {}),
          ...(autoStatus ? { automationStatus: autoStatus } : {}),
          ...(verdict ? { verdict } : {}),
          ...(fromIso ? { from: fromIso } : {}),
          ...(toIso ? { to: toIso } : {}),
          limit: 25,
          ...(cursor ? { cursor } : {}),
        });
        if (cursor) {
          setRuns((prev) => [...prev, ...page.items]);
          setRunsCursor(page.nextCursor);
        } else if (mode === 'merge') {
          setRuns((prev) => {
            if (prev.length === 0) return page.items;
            const freshById = new Map(page.items.map((r) => [r.attemptId, r]));
            const prevIds = new Set(prev.map((r) => r.attemptId));
            const newHead = page.items.filter((r) => !prevIds.has(r.attemptId));
            const updatedTail = prev.map(
              (r) => freshById.get(r.attemptId) ?? r,
            );
            return [...newHead, ...updatedTail];
          });
        } else {
          setRuns(page.items);
          setRunsCursor(page.nextCursor);
        }
      } catch (err) {
        if (mode === 'replace') {
          setRunsError(
            err instanceof Error ? err.message : 'Could not load test runs',
          );
        }
      } finally {
        if (mode === 'replace') setRunsLoading(false);
      }
    },
    [
      selectedProjectId,
      nodeId,
      environment,
      autoStatus,
      verdict,
      fromDate,
      toDate,
    ],
  );

  const loadChecks = useCallback(
    async (cursor?: string, mode: 'replace' | 'merge' = 'replace') => {
      if (mode === 'replace') {
        setChecksLoading(true);
        setChecksError(null);
      }
      try {
        const page = await api.listComparisonRuns({
          ...(checkStatus ? { status: checkStatus } : {}),
          limit: 25,
          ...(cursor ? { cursor } : {}),
        });
        if (cursor) {
          setChecks((prev) => [...prev, ...page.items]);
          setChecksCursor(page.nextCursor);
        } else if (mode === 'merge') {
          setChecks((prev) => {
            if (prev.length === 0) return page.items;
            const freshById = new Map(page.items.map((r) => [r.id, r]));
            const prevIds = new Set(prev.map((r) => r.id));
            const newHead = page.items.filter((r) => !prevIds.has(r.id));
            const updatedTail = prev.map((r) => freshById.get(r.id) ?? r);
            return [...newHead, ...updatedTail];
          });
        } else {
          setChecks(page.items);
          setChecksCursor(page.nextCursor);
        }
      } catch (err) {
        if (mode === 'replace') {
          setChecksError(
            err instanceof Error ? err.message : 'Could not load PDF checks',
          );
        }
      } finally {
        if (mode === 'replace') setChecksLoading(false);
      }
    },
    [checkStatus],
  );

  useEffect(() => {
    if (tab === 'runs') void loadRuns();
  }, [tab, loadRuns]);

  useEffect(() => {
    if (tab === 'checks') void loadChecks();
  }, [tab, loadChecks]);

  useEffect(() => {
    if (!selectedProjectId) {
      setSummary(null);
      return undefined;
    }
    let cancelled = false;
    setSummary((prev) =>
      prev && prev.projectId === selectedProjectId ? prev : null,
    );
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const stopPolling = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };
    const refreshLive = () => {
      void api
        .getProjectSummary(selectedProjectId)
        .then((s) => {
          if (!cancelled) setSummary(s);
        })
        .catch(() => undefined);
      if (tab === 'runs') void loadRuns(undefined, 'merge');
      if (tab === 'checks') void loadChecks(undefined, 'merge');
    };
    void api
      .getProjectSummary(selectedProjectId)
      .then((s) => {
        if (!cancelled) setSummary(s);
      })
      .catch(() => undefined);
    const startPolling = () => {
      if (pollTimer) return;
      pollTimer = setInterval(refreshLive, 3000);
    };

    const unsubscribe = api.subscribeProjectStream(selectedProjectId, {
      onOpen: () => {
        setLiveMode('live');
        stopPolling();
      },
      onSnapshot: (data) => {
        if (cancelled) return;
        setLiveMode('live');
        stopPolling();
        setSummary(data.summary);
        if (tab === 'runs') void loadRuns(undefined, 'merge');
        if (tab === 'checks') void loadChecks(undefined, 'merge');
      },
      onError: () => {
        setLiveMode('polling');
        startPolling();
      },
    });

    return () => {
      cancelled = true;
      unsubscribe();
      stopPolling();
    };
  }, [selectedProjectId, tab, loadRuns, loadChecks]);

  function clearFilters() {
    setEnvironment('');
    setAutoStatus('');
    setVerdict('');
    setFromDate('');
    setToDate('');
    if (nodeId) {
      searchParams.delete('nodeId');
      setSearchParams(searchParams, { replace: true });
    }
  }

  const hasFilters = Boolean(
    environment || autoStatus || verdict || fromDate || toDate || nodeId,
  );
  const cmp = summary?.comparison;
  const activeCount = cmp ? cmp.queued + cmp.running + cmp.waiting : 0;

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Test Runs</h1>
          <p className="page-subtitle">
            Automated test results and PDF checks update live as your tests run.
          </p>
        </div>
        <div className="page-actions">
          {selectedProjectId ? (
            <span className="live-indicator" title="Live updates enabled">
              <span
                className={`live-dot ${liveMode === 'live' ? (activeCount > 0 ? 'live-dot-active' : '') : 'live-dot-muted'}`}
                aria-hidden="true"
              />
              {liveMode === 'live' ? 'Live' : 'Auto-refresh'}
            </span>
          ) : null}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void (tab === 'runs' ? loadRuns() : loadChecks())}
            disabled={tab === 'runs' ? runsLoading : checksLoading}
          >
            <RefreshCw size={14} strokeWidth={1.75} />
            Refresh
          </button>
        </div>
      </div>

      {selectedProjectId && cmp ? (
        <div className="live-bar" aria-label="Live comparison counts">
          <div className="live-bar-counts">
            <span className="live-bar-item">
              <span
                className="status-dot"
                style={{ color: 'var(--info-fg)' }}
                aria-hidden="true"
              />
              <strong>{cmp.queued + cmp.running}</strong> Running
            </span>
            <span className="live-bar-item">
              <span
                className="status-dot"
                style={{ color: 'var(--warn-fg)' }}
                aria-hidden="true"
              />
              <strong>{cmp.waiting}</strong> Waiting for PDF
            </span>
            <span className="live-bar-item">
              <strong>{cmp.completed}</strong> Done
            </span>
            <span className="live-bar-item">
              <span
                className="status-dot"
                style={{ color: 'var(--pass-fg)' }}
                aria-hidden="true"
              />
              <strong>{cmp.match}</strong> Matched
            </span>
            <span className="live-bar-item">
              <span
                className="status-dot"
                style={{ color: 'var(--warn-fg)' }}
                aria-hidden="true"
              />
              <strong>{cmp.mismatch}</strong> Differences found
            </span>
            <span className="live-bar-item">
              <span
                className="status-dot"
                style={{ color: 'var(--fail-fg)' }}
                aria-hidden="true"
              />
              <strong>{cmp.failed + cmp.timedOut}</strong> Issues
            </span>
          </div>
        </div>
      ) : null}

      <Tabs
        label="Test runs view"
        activeId={tab}
        onChange={setTab}
        items={[
          { id: 'runs', label: 'All Test Runs', count: runs.length },
          { id: 'checks', label: 'PDF Checks Only', count: checks.length },
        ]}
      />

      {tab === 'runs' ? (
        !selectedProjectId ? (
          <div className="sheet">
            <EmptyState
              title="Select a project"
              description="Choose a project in the top bar or create one in Overview."
              action={
                <Link to="/" className="btn btn-primary btn-sm">
                  Go to overview
                </Link>
              }
            />
          </div>
        ) : (
          <div className="form-stack">
            <search>
              <div className="filter-bar">
                <div className="field" style={{ inlineSize: 150 }}>
                  <label className="field-label" htmlFor="tr-env">
                    Environment
                  </label>
                  <input
                    id="tr-env"
                    className="input"
                    value={environment}
                    onChange={(e) => setEnvironment(e.target.value)}
                    placeholder="All"
                  />
                </div>
                <div className="field" style={{ inlineSize: 145 }}>
                  <label className="field-label" htmlFor="tr-auto">
                    Test result
                  </label>
                  <select
                    id="tr-auto"
                    className="select"
                    value={autoStatus}
                    onChange={(e) =>
                      setAutoStatus(e.target.value as AttemptStatus | '')
                    }
                  >
                    <option value="">All</option>
                    <option value="passed">Passed</option>
                    <option value="failed">Failed</option>
                    <option value="running">Running</option>
                    <option value="blocked">Blocked</option>
                    <option value="skipped">Skipped</option>
                  </select>
                </div>
                <div className="field" style={{ inlineSize: 165 }}>
                  <label className="field-label" htmlFor="tr-ver">
                    PDF match
                  </label>
                  <select
                    id="tr-ver"
                    className="select"
                    value={verdict}
                    onChange={(e) =>
                      setVerdict(e.target.value as RunVerdict | '')
                    }
                  >
                    <option value="">All</option>
                    <option value="match">Matched</option>
                    <option value="mismatch">Differences found</option>
                  </select>
                </div>
                <div className="field" style={{ inlineSize: 150 }}>
                  <label className="field-label" htmlFor="tr-from">
                    From
                  </label>
                  <input
                    id="tr-from"
                    type="date"
                    className="input"
                    value={fromDate}
                    onChange={(e) => setFromDate(e.target.value)}
                  />
                </div>
                <div className="field" style={{ inlineSize: 150 }}>
                  <label className="field-label" htmlFor="tr-to">
                    To
                  </label>
                  <input
                    id="tr-to"
                    type="date"
                    className="input"
                    value={toDate}
                    onChange={(e) => setToDate(e.target.value)}
                  />
                </div>
                {hasFilters ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-sm"
                    style={{ marginBlockEnd: 2 }}
                    onClick={clearFilters}
                  >
                    Clear filters
                  </button>
                ) : null}
              </div>
            </search>

            {nodeId ? (
              <p className="field-hint">
                Showing test runs for the selected section.{' '}
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ paddingBlock: 0, paddingInline: 6 }}
                  onClick={() => {
                    searchParams.delete('nodeId');
                    setSearchParams(searchParams, { replace: true });
                  }}
                >
                  Show all sections
                </button>
              </p>
            ) : null}

            {runsError ? (
              <ErrorBanner
                message={runsError}
                onRetry={() => void loadRuns()}
              />
            ) : null}

            <section className="sheet">
              {runs.length === 0 ? (
                <EmptyState
                  title={
                    hasFilters ? 'No matching test runs' : 'No test runs yet'
                  }
                  description={
                    hasFilters
                      ? 'Try adjusting or clearing your filters.'
                      : 'Test runs appear here automatically when your automation suite runs.'
                  }
                  action={
                    hasFilters ? (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={clearFilters}
                      >
                        Clear filters
                      </button>
                    ) : undefined
                  }
                />
              ) : (
                <>
                  <div
                    className="table-scroll"
                    role="region"
                    aria-label="Test runs table"
                    tabIndex={0}
                  >
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th scope="col">Test case</th>
                          <th scope="col">Environment</th>
                          <th scope="col">Test result</th>
                          <th scope="col">PDF check</th>
                          <th scope="col">Match result</th>
                          <th scope="col" className="col-num">
                            Duration
                          </th>
                          <th scope="col">Started</th>
                        </tr>
                      </thead>
                      <tbody>
                        {runs.map((item) => {
                          const latestCmp = item.comparisons[0];
                          return (
                            <tr
                              key={item.attemptId}
                              className="cell-click"
                              onClick={() =>
                                navigate(`/attempts/${item.attemptId}`)
                              }
                            >
                              <td>
                                <Link
                                  to={`/attempts/${item.attemptId}`}
                                  className="row-link"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  {item.testCaseName}
                                </Link>
                                <span className="row-sub">
                                  {item.exampleKey ||
                                    `Run #${item.attemptNumber}`}
                                </span>
                              </td>
                              <td>
                                <span className="tag-chip">
                                  {item.environment}
                                </span>
                              </td>
                              <td>
                                <StatusPill status={item.automationStatus} />
                              </td>
                              <td>
                                {latestCmp ? (
                                  <Link
                                    to={`/comparisons/${latestCmp.id}`}
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <StatusPill
                                      status={latestCmp.comparisonStatus}
                                    />
                                  </Link>
                                ) : (
                                  <span style={{ color: 'var(--ink-muted)' }}>
                                    —
                                  </span>
                                )}
                              </td>
                              <td>
                                {latestCmp?.comparisonVerdict ? (
                                  <StatusPill
                                    status={latestCmp.comparisonVerdict}
                                  />
                                ) : (
                                  <span style={{ color: 'var(--ink-muted)' }}>
                                    —
                                  </span>
                                )}
                              </td>
                              <td className="col-num">
                                {formatDuration(item.durationMs)}
                              </td>
                              <td
                                className="num"
                                style={{ color: 'var(--ink-secondary)' }}
                              >
                                {formatDateTime(item.startedAt)}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                  {runsCursor ? (
                    <div className="table-footer">
                      <span>Showing {runs.length} test runs</span>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={runsLoading}
                        onClick={() => void loadRuns(runsCursor)}
                      >
                        Load more
                      </button>
                    </div>
                  ) : null}
                </>
              )}
            </section>
          </div>
        )
      ) : (
        <div className="form-stack">
          <div className="filter-bar">
            <div className="field" style={{ inlineSize: 170 }}>
              <label className="field-label" htmlFor="chk-status">
                Check status
              </label>
              <select
                id="chk-status"
                className="select"
                value={checkStatus}
                onChange={(e) =>
                  setCheckStatus(e.target.value as RunStatus | '')
                }
              >
                <option value="">All</option>
                <option value="queued">Queued</option>
                <option value="waiting">Waiting</option>
                <option value="running">Running</option>
                <option value="completed">Done</option>
                <option value="failed">Failed</option>
                <option value="timed_out">Timed out</option>
              </select>
            </div>
          </div>

          {checksError ? (
            <ErrorBanner
              message={checksError}
              onRetry={() => void loadChecks()}
            />
          ) : null}

          <section className="sheet">
            {checks.length === 0 ? (
              <EmptyState
                title="No PDF checks yet"
                description="PDF comparisons appear here automatically as documents are checked against approved PDFs."
              />
            ) : (
              <>
                <div
                  className="table-scroll"
                  role="region"
                  aria-label="PDF checks table"
                  tabIndex={0}
                >
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col">Document</th>
                        <th scope="col">Check status</th>
                        <th scope="col">Match result</th>
                        <th scope="col">Started</th>
                        <th scope="col">Finished</th>
                      </tr>
                    </thead>
                    <tbody>
                      {checks.map((r) => (
                        <tr
                          key={r.id}
                          className="cell-click"
                          onClick={() => navigate(`/comparisons/${r.id}`)}
                        >
                          <td>
                            <Link
                              to={`/comparisons/${r.id}`}
                              className="row-link"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {r.source.documentId}
                            </Link>
                          </td>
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
                            className="num"
                            style={{ color: 'var(--ink-secondary)' }}
                          >
                            {formatDateTime(r.createdAt)}
                          </td>
                          <td
                            className="num"
                            style={{ color: 'var(--ink-secondary)' }}
                          >
                            {formatDateTime(r.finishedAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {checksCursor ? (
                  <div className="table-footer">
                    <span>Showing {checks.length} PDF checks</span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={checksLoading}
                      onClick={() => void loadChecks(checksCursor)}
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
    </>
  );
}

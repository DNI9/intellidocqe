import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { api } from '../api/client';
import type {
  AttemptStatus,
  ComparisonRunResponse,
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
    async (cursor?: string) => {
      if (!selectedProjectId) {
        setRuns([]);
        setRunsCursor(null);
        return;
      }
      setRunsLoading(true);
      setRunsError(null);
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
        setRuns((prev) => (cursor ? [...prev, ...page.items] : page.items));
        setRunsCursor(page.nextCursor);
      } catch (err) {
        setRunsError(
          err instanceof Error ? err.message : 'Could not load test runs',
        );
      } finally {
        setRunsLoading(false);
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
    async (cursor?: string) => {
      setChecksLoading(true);
      setChecksError(null);
      try {
        const page = await api.listComparisonRuns({
          ...(checkStatus ? { status: checkStatus } : {}),
          limit: 25,
          ...(cursor ? { cursor } : {}),
        });
        setChecks((prev) => (cursor ? [...prev, ...page.items] : page.items));
        setChecksCursor(page.nextCursor);
      } catch (err) {
        setChecksError(
          err instanceof Error ? err.message : 'Could not load PDF checks',
        );
      } finally {
        setChecksLoading(false);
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

  const hasActiveRun = runs.some((item) =>
    item.comparisons.some(
      (c) =>
        c.comparisonStatus === 'queued' ||
        c.comparisonStatus === 'waiting' ||
        c.comparisonStatus === 'running',
    ),
  );
  const hasActiveCheck = checks.some(
    (r) =>
      r.status === 'queued' || r.status === 'waiting' || r.status === 'running',
  );

  useEffect(() => {
    if (tab === 'runs' && hasActiveRun && runs.length <= 25) {
      const id = setInterval(() => void loadRuns(), 4000);
      return () => clearInterval(id);
    }
    if (tab === 'checks' && hasActiveCheck && checks.length <= 25) {
      const id = setInterval(() => void loadChecks(), 4000);
      return () => clearInterval(id);
    }
    return undefined;
  }, [
    tab,
    hasActiveRun,
    hasActiveCheck,
    runs.length,
    checks.length,
    loadRuns,
    loadChecks,
  ]);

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

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Test Runs</h1>
          <p className="page-subtitle">
            Automated test results and PDF checks update here as your tests run.
          </p>
        </div>
        <div className="page-actions">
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

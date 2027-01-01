import { RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api } from '../api/client';
import type {
  AttemptStatus,
  RunStatus,
  RunVerdict,
  ScenarioHistoryItem,
} from '../api/types';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { StatusPill } from '../components/StatusPill';
import { useApp } from '../context/AppContext';
import { formatDateTime, formatDuration } from '../lib/format';

export function HistoryPage() {
  const { selectedProjectId } = useApp();
  const [searchParams, setSearchParams] = useSearchParams();

  const nodeId = searchParams.get('nodeId') ?? '';
  const [environment, setEnvironment] = useState(
    searchParams.get('environment') ?? '',
  );
  const [automationStatus, setAutomationStatus] = useState<AttemptStatus | ''>(
    (searchParams.get('automationStatus') as AttemptStatus | null) ?? '',
  );
  const [comparisonStatus, setComparisonStatus] = useState<RunStatus | ''>(
    (searchParams.get('comparisonStatus') as RunStatus | null) ?? '',
  );
  const [verdict, setVerdict] = useState<RunVerdict | ''>(
    (searchParams.get('verdict') as RunVerdict | null) ?? '',
  );
  const [batchId, setBatchId] = useState(searchParams.get('batchId') ?? '');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');

  const [items, setItems] = useState<ScenarioHistoryItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadHistory = useCallback(
    async (cursor?: string) => {
      if (!selectedProjectId) {
        setItems([]);
        setNextCursor(null);
        return;
      }
      setLoading(true);
      setError(null);
      try {
        const fromIso = fromDate
          ? new Date(`${fromDate}T00:00:00.000Z`).toISOString()
          : undefined;
        const toIso = toDate
          ? new Date(`${toDate}T23:59:59.999Z`).toISOString()
          : undefined;
        const page = await api.listProjectHistory(selectedProjectId, {
          ...(nodeId ? { nodeId } : {}),
          ...(batchId.trim() ? { batchId: batchId.trim() } : {}),
          ...(environment.trim() ? { environment: environment.trim() } : {}),
          ...(automationStatus ? { automationStatus } : {}),
          ...(comparisonStatus ? { comparisonStatus } : {}),
          ...(verdict ? { verdict } : {}),
          ...(fromIso ? { from: fromIso } : {}),
          ...(toIso ? { to: toIso } : {}),
          limit: 25,
          ...(cursor ? { cursor } : {}),
        });
        setItems((prev) => (cursor ? [...prev, ...page.items] : page.items));
        setNextCursor(page.nextCursor);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load history');
      } finally {
        setLoading(false);
      }
    },
    [
      selectedProjectId,
      nodeId,
      batchId,
      environment,
      automationStatus,
      comparisonStatus,
      verdict,
      fromDate,
      toDate,
    ],
  );

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  return (
    <>
      <div className="page-header">
        <div>
          <h1>History</h1>
          <p className="page-subtitle">
            Keyset-paginated scenario attempts with unmerged automation,
            comparison, and verdict states.
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadHistory()}
            disabled={loading}
          >
            <RefreshCw size={14} strokeWidth={1.75} />
            Refresh
          </button>
        </div>
      </div>

      {!selectedProjectId ? (
        <div className="sheet">
          <EmptyState
            title="Select a project"
            description="Choose a project in the top bar or create one in Catalog."
            action={
              <Link to="/catalog" className="btn btn-primary btn-sm">
                Open catalog
              </Link>
            }
          />
        </div>
      ) : (
        <>
          <search>
            <div className="filter-bar">
              <div className="field" style={{ inlineSize: 135 }}>
                <label className="field-label" htmlFor="hi-env">
                  Environment
                </label>
                <input
                  id="hi-env"
                  className="input"
                  value={environment}
                  onChange={(e) => setEnvironment(e.target.value)}
                  placeholder="All"
                />
              </div>
              <div className="field" style={{ inlineSize: 145 }}>
                <label className="field-label" htmlFor="hi-auto">
                  Automation
                </label>
                <select
                  id="hi-auto"
                  className="select"
                  value={automationStatus}
                  onChange={(e) =>
                    setAutomationStatus(e.target.value as AttemptStatus | '')
                  }
                >
                  <option value="">All</option>
                  <option value="running">running</option>
                  <option value="passed">passed</option>
                  <option value="failed">failed</option>
                  <option value="blocked">blocked</option>
                  <option value="skipped">skipped</option>
                </select>
              </div>
              <div className="field" style={{ inlineSize: 145 }}>
                <label className="field-label" htmlFor="hi-cmp">
                  Comparison
                </label>
                <select
                  id="hi-cmp"
                  className="select"
                  value={comparisonStatus}
                  onChange={(e) =>
                    setComparisonStatus(e.target.value as RunStatus | '')
                  }
                >
                  <option value="">All</option>
                  <option value="queued">queued</option>
                  <option value="waiting">waiting</option>
                  <option value="running">running</option>
                  <option value="completed">completed</option>
                  <option value="failed">failed</option>
                  <option value="timed_out">timed out</option>
                </select>
              </div>
              <div className="field" style={{ inlineSize: 130 }}>
                <label className="field-label" htmlFor="hi-ver">
                  Verdict
                </label>
                <select
                  id="hi-ver"
                  className="select"
                  value={verdict}
                  onChange={(e) =>
                    setVerdict(e.target.value as RunVerdict | '')
                  }
                >
                  <option value="">All</option>
                  <option value="match">match</option>
                  <option value="mismatch">mismatch</option>
                </select>
              </div>
              <div className="field" style={{ inlineSize: 190 }}>
                <label className="field-label" htmlFor="hi-batch">
                  Batch ID
                </label>
                <input
                  id="hi-batch"
                  className="input mono"
                  value={batchId}
                  onChange={(e) => setBatchId(e.target.value)}
                  placeholder="Optional UUID"
                />
              </div>
              <div className="field" style={{ inlineSize: 145 }}>
                <label className="field-label" htmlFor="hi-from">
                  From (UTC)
                </label>
                <input
                  id="hi-from"
                  type="date"
                  className="input"
                  value={fromDate}
                  onChange={(e) => setFromDate(e.target.value)}
                />
              </div>
              <div className="field" style={{ inlineSize: 145 }}>
                <label className="field-label" htmlFor="hi-to">
                  To (UTC)
                </label>
                <input
                  id="hi-to"
                  type="date"
                  className="input"
                  value={toDate}
                  onChange={(e) => setToDate(e.target.value)}
                />
              </div>
              {nodeId ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  style={{ marginBlockEnd: 3 }}
                  onClick={() => {
                    const next = new URLSearchParams(searchParams);
                    next.delete('nodeId');
                    setSearchParams(next);
                  }}
                >
                  Clear node filter ({nodeId.slice(0, 8)})
                </button>
              ) : null}
            </div>
          </search>

          {error ? (
            <ErrorBanner message={error} onRetry={() => void loadHistory()} />
          ) : null}

          <section className="sheet">
            {items.length === 0 ? (
              <EmptyState
                title="No matching attempts"
                description="Adjust your filters or run the guided workflow to record scenario attempts."
              />
            ) : (
              <>
                <div
                  className="table-scroll"
                  role="region"
                  aria-label="Scenario history table"
                  tabIndex={0}
                >
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col">Test case</th>
                        <th scope="col">Env</th>
                        <th scope="col" className="col-num">
                          #
                        </th>
                        <th scope="col">Automation</th>
                        <th scope="col">Comparison</th>
                        <th scope="col">Verdict</th>
                        <th scope="col" className="col-num">
                          Duration
                        </th>
                        <th scope="col">Started</th>
                      </tr>
                    </thead>
                    <tbody>
                      {items.map((item) => {
                        const cmp = item.comparisons[0];
                        return (
                          <tr key={item.attemptId}>
                            <td>
                              <Link
                                to={`/attempts/${item.attemptId}`}
                                className="row-link"
                              >
                                {item.testCaseName}
                              </Link>
                              <span className="row-sub mono">
                                {item.caseKey}
                                {item.exampleKey ? ` · ${item.exampleKey}` : ''}
                                {item.comparisons.length > 1
                                  ? ` · ${item.comparisons.length} PDFs`
                                  : ''}
                              </span>
                            </td>
                            <td>
                              <span className="tag-chip">
                                {item.environment}
                              </span>
                            </td>
                            <td className="col-num">{item.attemptNumber}</td>
                            <td>
                              <StatusPill status={item.automationStatus} />
                            </td>
                            <td>
                              {cmp ? (
                                <Link to={`/comparisons/${cmp.id}`}>
                                  <StatusPill status={cmp.comparisonStatus} />
                                </Link>
                              ) : (
                                <span style={{ color: 'var(--ink-muted)' }}>
                                  —
                                </span>
                              )}
                            </td>
                            <td>
                              {cmp?.comparisonVerdict ? (
                                <StatusPill status={cmp.comparisonVerdict} />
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
                {nextCursor ? (
                  <div className="table-footer">
                    <span>Showing {items.length} attempts</span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={loading}
                      onClick={() => void loadHistory(nextCursor)}
                    >
                      Load more
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </section>
        </>
      )}
    </>
  );
}

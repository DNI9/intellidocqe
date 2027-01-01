import { ArrowUpRight, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api/client';
import type { AttemptDetail, EventLogItem } from '../api/types';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { StatusPill, labelForStatus } from '../components/StatusPill';
import { Tabs } from '../components/Tabs';
import {
  formatBytes,
  formatDateTime,
  formatDuration,
  humanizeArtifactKind,
  humanizeEvent,
  humanizeOperation,
} from '../lib/format';

type DetailTab = 'activity' | 'steps' | 'comparisons' | 'documents' | 'files';

export function AttemptDetailPage() {
  const { attemptId = '' } = useParams();
  const [tab, setTab] = useState<DetailTab>('activity');
  const [detail, setDetail] = useState<AttemptDetail | null>(null);
  const [events, setEvents] = useState<EventLogItem[]>([]);
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());
  const [liveMode, setLiveMode] = useState<'live' | 'polling'>('live');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (silent = false) => {
      if (!attemptId) return;
      if (!silent) {
        setLoading(true);
        setError(null);
      }
      try {
        const [det, evPage] = await Promise.all([
          api.getAttemptDetail(attemptId),
          api.listAttemptEvents(attemptId, { limit: 100 }),
        ]);
        setDetail(det);
        setEvents(evPage.items);
      } catch (err) {
        if (!silent) {
          setError(
            err instanceof Error
              ? err.message
              : 'Could not load test run details',
          );
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [attemptId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const hasPendingComparison =
    detail?.comparisons.some(
      (c) =>
        c.comparisonStatus === 'queued' ||
        c.comparisonStatus === 'waiting' ||
        c.comparisonStatus === 'running',
    ) ?? true;

  useEffect(() => {
    if (!attemptId || !hasPendingComparison) return undefined;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const stopPolling = () => {
      if (pollTimer) {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    };
    const startPolling = () => {
      if (pollTimer) return;
      pollTimer = setInterval(() => void load(true), 3000);
    };

    const unsubscribe = api.subscribeAttemptStream(attemptId, {
      onOpen: () => {
        setLiveMode('live');
        stopPolling();
      },
      onUpdate: (data) => {
        setLiveMode('live');
        stopPolling();
        setDetail(data.detail);
        setEvents(data.events);
      },
      onError: () => {
        setLiveMode('polling');
        startPolling();
      },
    });

    return () => {
      unsubscribe();
      stopPolling();
    };
  }, [attemptId, hasPendingComparison, load]);

  function toggleExpanded(id: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  if (error && !detail) {
    return <ErrorBanner message={error} onRetry={() => void load()} />;
  }

  if (!detail) {
    return (
      <div className="sheet">
        <div className="empty-state">
          <p className="empty-desc">Loading test run…</p>
        </div>
      </div>
    );
  }

  const latestCmp = detail.comparisons[0];

  return (
    <>
      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <Link to="/runs">Test Runs</Link>
        {detail.nodePath.map((n) => (
          <span key={n.id} style={{ display: 'contents' }}>
            <span aria-hidden="true">/</span>
            <Link to={`/runs?nodeId=${encodeURIComponent(n.id)}`}>
              {n.name}
            </Link>
          </span>
        ))}
        <span aria-hidden="true">/</span>
        <span className="breadcrumb-current">{detail.testCase.name}</span>
      </nav>

      <div className="page-header">
        <div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              flexWrap: 'wrap',
            }}
          >
            <h1>{detail.testCase.name}</h1>
            <StatusPill
              status={detail.automationStatus}
              label={`Test: ${labelForStatus(detail.automationStatus)}`}
            />
            {latestCmp?.comparisonVerdict ? (
              <StatusPill
                status={latestCmp.comparisonVerdict}
                label={`PDF: ${labelForStatus(latestCmp.comparisonVerdict)}`}
              />
            ) : latestCmp ? (
              <StatusPill
                status={latestCmp.comparisonStatus}
                label={`PDF check: ${labelForStatus(latestCmp.comparisonStatus)}`}
              />
            ) : null}
          </div>
          <p className="page-subtitle">
            Run #{detail.attemptNumber} · {detail.batch.environment}
            {detail.scenarioRun.exampleKey
              ? ` · ${detail.scenarioRun.exampleKey}`
              : ''}
          </p>
        </div>
        <div className="page-actions">
          {hasPendingComparison ? (
            <span className="live-indicator" title="Live updates enabled">
              <span
                className={`live-dot ${liveMode === 'live' ? 'live-dot-active' : 'live-dot-muted'}`}
                aria-hidden="true"
              />
              {liveMode === 'live' ? 'Live' : 'Auto-refresh'}
            </span>
          ) : null}
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void load()}
            disabled={loading}
          >
            <RefreshCw size={14} strokeWidth={1.75} />
            Refresh
          </button>
          {latestCmp ? (
            <Link
              to={`/comparisons/${latestCmp.id}`}
              className="btn btn-primary"
            >
              View PDF comparison
            </Link>
          ) : null}
        </div>
      </div>

      <section className="sheet">
        <div className="sheet-body meta-grid">
          <div className="meta-item">
            <span className="meta-label">Batch</span>
            <span className="meta-value">{detail.batch.externalRunId}</span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Environment</span>
            <span className="meta-value">{detail.batch.environment}</span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Duration</span>
            <span className="meta-value num">
              {formatDuration(detail.durationMs)}
            </span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Started</span>
            <span className="meta-value num">
              {formatDateTime(detail.startedAt)}
            </span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Finished</span>
            <span className="meta-value num">
              {formatDateTime(detail.finishedAt)}
            </span>
          </div>
          {detail.dataVersion ? (
            <div className="meta-item">
              <span className="meta-label">Test data</span>
              <span className="meta-value">v{detail.dataVersion.version}</span>
            </div>
          ) : null}
        </div>
      </section>

      <Tabs
        label="Test run details"
        activeId={tab}
        onChange={setTab}
        items={[
          { id: 'activity', label: 'Activity Log', count: events.length },
          { id: 'steps', label: 'Steps', count: detail.steps.length },
          {
            id: 'comparisons',
            label: 'PDF Checks',
            count: detail.comparisons.length,
          },
          {
            id: 'documents',
            label: 'Generated PDFs',
            count: detail.documentRequests.length,
          },
          { id: 'files', label: 'Files', count: detail.evidence.length },
        ]}
      />

      {tab === 'activity' ? (
        <section className="sheet">
          {events.length === 0 ? (
            <EmptyState
              title="No activity recorded yet"
              description="Lifecycle updates appear here automatically as documents are requested, generated, and compared."
            />
          ) : (
            <ul className="activity-list" aria-label="Activity log">
              {events.map((ev) => {
                const isExpanded = expandedIds.has(ev.id);
                const hasMeta =
                  ev.safeMetadata && Object.keys(ev.safeMetadata).length > 0;
                return (
                  <li key={ev.id} className="activity-row">
                    <div className="activity-main">
                      <span className="activity-title">
                        {humanizeEvent(ev.eventType, ev.safeMetadata)}
                      </span>
                      <span className="activity-meta num">
                        {formatDateTime(ev.occurredAt)}
                      </span>
                    </div>
                    {hasMeta ? (
                      <div>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ paddingInline: 4, minBlockSize: 22 }}
                          aria-expanded={isExpanded}
                          onClick={() => toggleExpanded(ev.id)}
                        >
                          {isExpanded ? 'Hide details' : 'Details'}
                        </button>
                        {isExpanded ? (
                          <pre className="activity-json">
                            {JSON.stringify(ev.safeMetadata, null, 2)}
                          </pre>
                        ) : null}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}

      {tab === 'steps' ? (
        <section className="sheet">
          {detail.steps.length === 0 ? (
            <EmptyState
              title="No steps recorded"
              description="Step-by-step results will appear here when provided by your test suite."
            />
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col" className="col-num">
                      #
                    </th>
                    <th scope="col">Step</th>
                    <th scope="col">Result</th>
                    <th scope="col" className="col-num">
                      Duration
                    </th>
                    <th scope="col">Notes</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.steps.map((s) => (
                    <tr key={s.id}>
                      <td className="col-num num">{s.sequenceNo}</td>
                      <td style={{ fontWeight: 500 }}>{s.name}</td>
                      <td>
                        <StatusPill status={s.status} />
                      </td>
                      <td className="col-num">
                        {formatDuration(s.durationMs)}
                      </td>
                      <td style={{ color: 'var(--ink-secondary)' }}>
                        {s.errorMessage ?? '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {tab === 'comparisons' ? (
        <section className="sheet">
          {detail.comparisons.length === 0 ? (
            <EmptyState
              title="No PDF checks for this run"
              description="PDF checks appear here automatically once linked to this test run."
            />
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Check status</th>
                    <th scope="col">Match result</th>
                    <th scope="col" className="col-num">
                      Differences
                    </th>
                    <th scope="col">Finished</th>
                    <th scope="col" style={{ inlineSize: 120 }} />
                  </tr>
                </thead>
                <tbody>
                  {detail.comparisons.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <StatusPill status={c.comparisonStatus} />
                      </td>
                      <td>
                        {c.comparisonVerdict ? (
                          <StatusPill status={c.comparisonVerdict} />
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="col-num num">{c.findingsCount}</td>
                      <td
                        className="num"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {formatDateTime(c.finishedAt)}
                      </td>
                      <td style={{ textAlign: 'end' }}>
                        <Link
                          to={`/comparisons/${c.id}`}
                          className="btn btn-secondary btn-sm"
                        >
                          View details
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {tab === 'documents' ? (
        <div className="form-stack">
          <section className="sheet">
            {detail.documentRequests.length === 0 ? (
              <EmptyState
                title="No generated PDFs"
                description="Documents requested during this test run appear here."
              />
            ) : (
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Document</th>
                      <th scope="col">Type</th>
                      <th scope="col">Mode</th>
                      <th scope="col">Status</th>
                      <th scope="col">Requested</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.documentRequests.map((d) => (
                      <tr key={d.id}>
                        <td style={{ fontWeight: 500 }}>{d.sourceReference}</td>
                        <td>
                          <span className="tag-chip">{d.documentType}</span>
                        </td>
                        <td style={{ color: 'var(--ink-secondary)' }}>
                          {d.mode === 'trigger-and-fetch'
                            ? 'Request & fetch'
                            : 'Fetch only'}
                        </td>
                        <td>
                          <StatusPill status={d.status} />
                        </td>
                        <td
                          className="num"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          {formatDateTime(d.requestedAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {detail.documentAttempts && detail.documentAttempts.length > 0 ? (
            <section className="sheet">
              <div className="sheet-header">
                <div>
                  <h2 className="sheet-title">Delivery attempts</h2>
                  <p className="sheet-desc">
                    Background requests made to generate and download PDFs.
                  </p>
                </div>
              </div>
              <div className="table-scroll">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col" className="col-num">
                        #
                      </th>
                      <th scope="col">Step</th>
                      <th scope="col">Result</th>
                      <th scope="col">Error</th>
                      <th scope="col">Time</th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.documentAttempts.map((a) => (
                      <tr key={a.id}>
                        <td className="col-num num">{a.attemptNumber}</td>
                        <td style={{ fontWeight: 500 }}>
                          {humanizeOperation(a.operation)}
                        </td>
                        <td>
                          <StatusPill status={a.status} />
                        </td>
                        <td style={{ color: 'var(--ink-secondary)' }}>
                          {a.errorCode ?? '—'}
                        </td>
                        <td
                          className="num"
                          style={{ color: 'var(--ink-secondary)' }}
                        >
                          {formatDateTime(a.occurredAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      {tab === 'files' ? (
        <section className="sheet">
          {detail.evidence.length === 0 ? (
            <EmptyState
              title="No files attached"
              description="Logs, screenshots, and reports attached to this test run appear here."
            />
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Type</th>
                    <th scope="col" className="col-num">
                      Size
                    </th>
                    <th scope="col">Added</th>
                    <th scope="col" style={{ inlineSize: 120 }} />
                  </tr>
                </thead>
                <tbody>
                  {detail.evidence.map((ev) => (
                    <tr key={ev.id}>
                      <td style={{ fontWeight: 500 }}>
                        {humanizeArtifactKind(ev.kind)}
                      </td>
                      <td className="col-num">{formatBytes(ev.sizeBytes)}</td>
                      <td
                        className="num"
                        style={{ color: 'var(--ink-secondary)' }}
                      >
                        {formatDateTime(ev.createdAt)}
                      </td>
                      <td style={{ textAlign: 'end' }}>
                        <a
                          href={ev.downloadUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="btn btn-secondary btn-sm"
                        >
                          Open
                          <ArrowUpRight size={13} />
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}
    </>
  );
}

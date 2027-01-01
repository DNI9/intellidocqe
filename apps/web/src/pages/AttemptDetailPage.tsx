import { Download, Plus, Upload } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router';
import { api } from '../api/client';
import type {
  ArtifactKind,
  AttemptDetail,
  DocumentRequestStatus,
  EventLogItem,
  StepStatus,
} from '../api/types';
import { CopyableId } from '../components/CopyableId';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { FileDropzone } from '../components/FileDropzone';
import { StatusPill } from '../components/StatusPill';
import { Tabs } from '../components/Tabs';
import { useApp } from '../context/AppContext';
import { formatBytes, formatDateTime, formatDuration } from '../lib/format';

type DetailTab = 'steps' | 'documents' | 'comparisons' | 'evidence' | 'events';

export function AttemptDetailPage() {
  const { attemptId = '' } = useParams();
  const { toast } = useApp();

  const [tab, setTab] = useState<DetailTab>('steps');
  const [detail, setDetail] = useState<AttemptDetail | null>(null);
  const [events, setEvents] = useState<EventLogItem[]>([]);
  const [eventsCursor, setEventsCursor] = useState<string | null>(null);
  const [eventTypeFilter, setEventTypeFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Finish running attempt
  const [finishStatus, setFinishStatus] = useState<StepStatus>('passed');

  // Upload evidence
  const [evKind, setEvKind] = useState<ArtifactKind>('log');
  const [evFile, setEvFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);

  // Append event
  const [newEventKey, setNewEventKey] = useState('');
  const [newEventType, setNewEventType] = useState('note.added');
  const [newEventMeta, setNewEventMeta] = useState('{}');

  const loadDetail = useCallback(async () => {
    if (!attemptId) return;
    setLoading(true);
    setError(null);
    try {
      setDetail(await api.getAttemptDetail(attemptId));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load attempt detail',
      );
    } finally {
      setLoading(false);
    }
  }, [attemptId]);

  const loadEvents = useCallback(
    async (cursor?: string) => {
      if (!attemptId) return;
      try {
        const page = await api.listAttemptEvents(attemptId, {
          ...(eventTypeFilter.trim()
            ? { eventType: eventTypeFilter.trim() }
            : {}),
          limit: 30,
          ...(cursor ? { cursor } : {}),
        });
        setEvents((prev) => (cursor ? [...prev, ...page.items] : page.items));
        setEventsCursor(page.nextCursor);
      } catch (err) {
        toast(
          err instanceof Error ? err.message : 'Could not load events',
          'error',
        );
      }
    },
    [attemptId, eventTypeFilter, toast],
  );

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    if (tab === 'events') void loadEvents();
  }, [tab, loadEvents]);

  async function handleFinishAttempt() {
    try {
      await api.finishAttempt(attemptId, finishStatus);
      toast(`Attempt marked ${finishStatus}`);
      await loadDetail();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Finish failed', 'error');
    }
  }

  async function handleTransitionDoc(
    docId: string,
    next: Exclude<DocumentRequestStatus, 'pending'>,
  ) {
    try {
      await api.transitionDocumentRequest(docId, next);
      toast(`Document request marked ${next}`);
      await loadDetail();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Transition failed', 'error');
    }
  }

  async function handleUploadEvidence(e: React.FormEvent) {
    e.preventDefault();
    if (!evFile) return;
    setUploading(true);
    try {
      await api.uploadEvidence('attempt', attemptId, evKind, evFile);
      toast('Evidence uploaded');
      setEvFile(null);
      await loadDetail();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Upload failed', 'error');
    } finally {
      setUploading(false);
    }
  }

  async function handleAppendEvent(e: React.FormEvent) {
    e.preventDefault();
    try {
      const safeMetadata = JSON.parse(newEventMeta) as Record<string, unknown>;
      await api.createResource('execution_events', {
        attempt_id: attemptId,
        event_key: newEventKey.trim(),
        event_type: newEventType.trim(),
        safe_metadata: safeMetadata,
      });
      toast('Event appended');
      setNewEventKey('');
      await loadEvents();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Event failed', 'error');
    }
  }

  if (loading && !detail) {
    return (
      <div className="sheet">
        <div className="empty-state">
          <p className="empty-desc">Loading attempt…</p>
        </div>
      </div>
    );
  }

  if (error || !detail) {
    return (
      <ErrorBanner
        message={error ?? 'Attempt not found'}
        onRetry={() => void loadDetail()}
      />
    );
  }

  return (
    <>
      <nav className="breadcrumbs" aria-label="Breadcrumb">
        <Link to="/history">History</Link>
        {detail.nodePath.map((n) => (
          <span
            key={n.id}
            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
          >
            <span aria-hidden="true">/</span>
            <Link to={`/history?nodeId=${encodeURIComponent(n.id)}`}>
              {n.name}
            </Link>
          </span>
        ))}
        <span aria-hidden="true">/</span>
        <span className="breadcrumb-current">
          Attempt #{detail.attemptNumber}
        </span>
      </nav>

      <div className="page-header">
        <div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              flexWrap: 'wrap',
            }}
          >
            <h1>{detail.testCase.name}</h1>
            <StatusPill
              status={detail.automationStatus}
              label={`automation: ${detail.automationStatus}`}
            />
          </div>
          <p className="page-subtitle">
            <span className="tag-chip">{detail.testCase.caseKey}</span>{' '}
            <span className="tag-chip">{detail.batch.environment}</span>{' '}
            <CopyableId value={detail.attemptId} length={10} />
          </p>
        </div>
        {detail.automationStatus === 'running' ? (
          <div className="page-actions">
            <select
              className="select"
              style={{ inlineSize: 120 }}
              value={finishStatus}
              onChange={(e) => setFinishStatus(e.target.value as StepStatus)}
              aria-label="Final attempt status"
            >
              <option value="passed">passed</option>
              <option value="failed">failed</option>
              <option value="blocked">blocked</option>
              <option value="skipped">skipped</option>
            </select>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleFinishAttempt()}
            >
              Finish attempt
            </button>
          </div>
        ) : null}
      </div>

      <section className="sheet">
        <div className="sheet-body meta-grid">
          <div className="meta-item">
            <span className="meta-label">Batch</span>
            <span className="meta-value mono">
              {detail.batch.externalRunId} ({detail.batch.status})
            </span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Framework</span>
            <span className="meta-value mono">{detail.batch.framework}</span>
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
            <span className="meta-label">Git commit</span>
            <span className="meta-value mono">
              {detail.batch.gitCommit ?? '—'}
            </span>
          </div>
          <div className="meta-item">
            <span className="meta-label">Data version</span>
            <span className="meta-value mono">
              {detail.dataVersion
                ? `v${detail.dataVersion.version} (${detail.dataVersion.schemaVersion})`
                : '—'}
            </span>
          </div>
        </div>
      </section>

      <Tabs
        label="Attempt detail sections"
        activeId={tab}
        onChange={setTab}
        items={[
          { id: 'steps', label: 'Steps', count: detail.steps.length },
          {
            id: 'documents',
            label: 'Document Requests',
            count: detail.documentRequests.length,
          },
          {
            id: 'comparisons',
            label: 'Comparisons',
            count: detail.comparisons.length,
          },
          { id: 'evidence', label: 'Evidence', count: detail.evidence.length },
          { id: 'events', label: 'Events Log' },
        ]}
      />

      {tab === 'steps' ? (
        <section className="sheet">
          {detail.steps.length === 0 ? (
            <EmptyState
              title="No step results recorded"
              description="Step results appear here while the attempt is running."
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
                    <th scope="col">Status</th>
                    <th scope="col" className="col-num">
                      Duration
                    </th>
                    <th scope="col">Error</th>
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
                      <td
                        style={{
                          fontSize: 'var(--text-xs)',
                          color: 'var(--fail-fg)',
                        }}
                      >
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

      {tab === 'documents' ? (
        <section className="sheet">
          {detail.documentRequests.length === 0 ? (
            <EmptyState
              title="No document requests"
              description="Create a fetch-only document request to link generated PDFs."
            />
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Request key</th>
                    <th scope="col">Type</th>
                    <th scope="col">Local reference</th>
                    <th scope="col">Status</th>
                    <th scope="col">Deadline</th>
                    <th scope="col" className="col-num">
                      Transition
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {detail.documentRequests.map((dr) => (
                    <tr key={dr.id}>
                      <td className="mono">{dr.requestKey}</td>
                      <td>
                        <span className="tag-chip">{dr.documentType}</span>
                      </td>
                      <td className="mono">{dr.sourceReference}</td>
                      <td>
                        <StatusPill status={dr.status} />
                      </td>
                      <td className="num">{formatDateTime(dr.deadlineAt)}</td>
                      <td className="col-num">
                        {dr.status === 'pending' ||
                        dr.status === 'submitted' ? (
                          <span className="row-actions">
                            {dr.status === 'pending' ? (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() =>
                                  void handleTransitionDoc(dr.id, 'submitted')
                                }
                              >
                                Submitted
                              </button>
                            ) : null}
                            <button
                              type="button"
                              className="btn btn-secondary btn-sm"
                              onClick={() =>
                                void handleTransitionDoc(dr.id, 'ready')
                              }
                            >
                              Ready
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() =>
                                void handleTransitionDoc(dr.id, 'failed')
                              }
                            >
                              Failed
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() =>
                                void handleTransitionDoc(dr.id, 'timed_out')
                              }
                            >
                              Timed out
                            </button>
                          </span>
                        ) : (
                          '—'
                        )}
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
              title="No linked comparisons"
              description="Queue a comparison run linked to this attempt to inspect PDF findings."
            />
          ) : (
            <div className="table-scroll">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Comparison</th>
                    <th scope="col">Status</th>
                    <th scope="col">Verdict</th>
                    <th scope="col" className="col-num">
                      Findings
                    </th>
                    <th scope="col">Failure code</th>
                    <th scope="col">Created</th>
                  </tr>
                </thead>
                <tbody>
                  {detail.comparisons.map((c) => (
                    <tr key={c.id}>
                      <td>
                        <Link
                          to={`/comparisons/${c.id}`}
                          className="row-link mono"
                        >
                          {c.id.slice(0, 8)}
                        </Link>
                      </td>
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
                      <td className="mono">{c.failureCode ?? '—'}</td>
                      <td className="num">{formatDateTime(c.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ) : null}

      {tab === 'evidence' ? (
        <div className="split-grid" style={{ alignItems: 'start' }}>
          <section className="sheet">
            <div className="sheet-header">
              <h2 className="sheet-title">Upload attempt evidence</h2>
            </div>
            <form
              className="sheet-body form-stack"
              onSubmit={handleUploadEvidence}
            >
              <div className="field">
                <label className="field-label" htmlFor="att-ev-kind">
                  Kind
                </label>
                <select
                  id="att-ev-kind"
                  className="select"
                  value={evKind}
                  onChange={(e) => setEvKind(e.target.value as ArtifactKind)}
                >
                  <option value="log">log</option>
                  <option value="screenshot">screenshot</option>
                  <option value="pdf">pdf</option>
                  <option value="report">report</option>
                  <option value="payload">payload</option>
                  <option value="other">other</option>
                </select>
              </div>
              <FileDropzone
                label="Choose evidence file"
                file={evFile}
                onSelect={setEvFile}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={uploading || !evFile}
              >
                <Upload size={14} />
                {uploading ? 'Uploading…' : 'Upload evidence'}
              </button>
            </form>
          </section>

          <section className="sheet">
            <div className="sheet-header">
              <h2 className="sheet-title">Attached evidence</h2>
            </div>
            {detail.evidence.length === 0 ? (
              <EmptyState
                title="No evidence yet"
                description="Uploaded logs, screenshots, PDFs, or reports appear here."
              />
            ) : (
              <div className="table-scroll">
                <table className="data-table" style={{ minInlineSize: 400 }}>
                  <thead>
                    <tr>
                      <th scope="col">Kind</th>
                      <th scope="col">SHA-256</th>
                      <th scope="col" className="col-num">
                        Size
                      </th>
                      <th scope="col" className="col-num">
                        File
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {detail.evidence.map((ev) => (
                      <tr key={ev.id}>
                        <td>
                          <span className="tag-chip">{ev.kind}</span>
                        </td>
                        <td>
                          <CopyableId value={ev.sha256} length={10} />
                        </td>
                        <td className="col-num">{formatBytes(ev.sizeBytes)}</td>
                        <td className="col-num">
                          <a
                            href={ev.downloadUrl}
                            className="btn btn-ghost btn-sm"
                            target="_blank"
                            rel="noreferrer"
                          >
                            <Download size={13} />
                            Open
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      ) : null}

      {tab === 'events' ? (
        <div className="form-stack" style={{ gap: 16 }}>
          <section className="sheet">
            <div className="sheet-header">
              <h2 className="sheet-title">Append execution event</h2>
              <span className="sheet-desc">
                Allowed even after attempt completion.
              </span>
            </div>
            <form
              className="sheet-body form-stack"
              onSubmit={handleAppendEvent}
            >
              <div className="form-grid">
                <div className="field">
                  <label className="field-label" htmlFor="ae-key">
                    Event key
                  </label>
                  <input
                    id="ae-key"
                    className="input mono"
                    value={newEventKey}
                    onChange={(e) => setNewEventKey(e.target.value)}
                    placeholder={`evt-${Date.now()}`}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="ae-type">
                    Event type
                  </label>
                  <input
                    id="ae-type"
                    className="input mono"
                    value={newEventType}
                    onChange={(e) => setNewEventType(e.target.value)}
                    required
                  />
                </div>
                <div className="field span-2">
                  <label className="field-label" htmlFor="ae-meta">
                    Safe metadata (JSON)
                  </label>
                  <textarea
                    id="ae-meta"
                    className="textarea"
                    value={newEventMeta}
                    onChange={(e) => setNewEventMeta(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <button type="submit" className="btn btn-primary btn-sm">
                  <Plus size={13} />
                  Append event
                </button>
              </div>
            </form>
          </section>

          <section className="sheet">
            <div className="sheet-header">
              <h2 className="sheet-title">Event log</h2>
              <div className="filter-bar">
                <input
                  className="input mono"
                  style={{ inlineSize: 200, minBlockSize: 28 }}
                  value={eventTypeFilter}
                  onChange={(e) => setEventTypeFilter(e.target.value)}
                  placeholder="Filter eventType…"
                  aria-label="Filter by event type"
                />
              </div>
            </div>
            {events.length === 0 ? (
              <EmptyState
                title="No events"
                description="Structured execution events linked to this attempt appear here."
              />
            ) : (
              <>
                <div className="table-scroll">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th scope="col">Time</th>
                        <th scope="col">Type</th>
                        <th scope="col">Key</th>
                        <th scope="col">Metadata</th>
                      </tr>
                    </thead>
                    <tbody>
                      {events.map((ev) => (
                        <tr key={ev.id}>
                          <td className="num">
                            {formatDateTime(ev.occurredAt)}
                          </td>
                          <td>
                            <span className="tag-chip">{ev.eventType}</span>
                          </td>
                          <td className="mono">{ev.eventKey}</td>
                          <td
                            className="mono"
                            style={{ fontSize: '0.72rem', maxInlineSize: 360 }}
                          >
                            {JSON.stringify(ev.safeMetadata)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {eventsCursor ? (
                  <div className="table-footer">
                    <span>Showing {events.length} events</span>
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      onClick={() => void loadEvents(eventsCursor)}
                    >
                      Load more
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </section>
        </div>
      ) : null}
    </>
  );
}

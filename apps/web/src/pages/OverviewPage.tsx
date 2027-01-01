import { Plus, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api } from '../api/client';
import type {
  NodeSummary,
  ProjectSummary,
  ScenarioHistoryItem,
} from '../api/types';
import { EmptyState } from '../components/EmptyState';
import { ErrorBanner } from '../components/ErrorBanner';
import { Modal } from '../components/Modal';
import { StatusPill } from '../components/StatusPill';
import { useApp } from '../context/AppContext';
import { formatDateTime, formatDuration, formatPercent } from '../lib/format';

function flattenNodes(
  nodes: NodeSummary[],
  depth = 0,
): Array<{ node: NodeSummary; indent: number }> {
  const out: Array<{ node: NodeSummary; indent: number }> = [];
  for (const node of nodes) {
    out.push({ node, indent: depth });
    if (node.children.length > 0) {
      out.push(...flattenNodes(node.children, depth + 1));
    }
  }
  return out;
}

export function OverviewPage() {
  const {
    projects,
    projectsLoading,
    projectsError,
    selectedProjectId,
    refreshProjects,
    toast,
  } = useApp();
  const navigate = useNavigate();

  const [environment, setEnvironment] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [summary, setSummary] = useState<ProjectSummary | null>(null);
  const [recent, setRecent] = useState<ScenarioHistoryItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [projectKey, setProjectKey] = useState('');
  const [projectName, setProjectName] = useState('');
  const [creating, setCreating] = useState(false);

  const loadData = useCallback(async () => {
    if (!selectedProjectId) {
      setSummary(null);
      setRecent([]);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const env = environment.trim() || undefined;
      const [sumRes, histRes] = await Promise.all([
        api.getProjectSummary(selectedProjectId, {
          ...(env ? { environment: env } : {}),
          includeArchived,
        }),
        api.listProjectHistory(selectedProjectId, {
          ...(env ? { environment: env } : {}),
          limit: 8,
        }),
      ]);
      setSummary(sumRes);
      setRecent(histRes.items);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load project summary',
      );
    } finally {
      setLoading(false);
    }
  }, [selectedProjectId, environment, includeArchived]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    try {
      const created = await api.createResource<{ id: string }>('projects', {
        project_key: projectKey.trim(),
        name: projectName.trim(),
      });
      toast('Project created');
      setProjectKey('');
      setProjectName('');
      setCreateOpen(false);
      await refreshProjects(created.id);
    } catch (err) {
      toast(
        err instanceof Error ? err.message : 'Could not create project',
        'error',
      );
    } finally {
      setCreating(false);
    }
  }

  if (projectsLoading && projects.length === 0) {
    return (
      <div className="sheet">
        <div className="empty-state">
          <p className="empty-desc">Loading workspace…</p>
        </div>
      </div>
    );
  }

  if (projectsError) {
    return (
      <ErrorBanner
        message={projectsError}
        onRetry={() => void refreshProjects()}
      />
    );
  }

  const createModal = (
    <Modal
      open={createOpen}
      title="New project"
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
            form="new-project-form"
            className="btn btn-primary"
            disabled={creating}
          >
            {creating ? 'Creating…' : 'Create project'}
          </button>
        </>
      }
    >
      <form
        id="new-project-form"
        className="form-stack"
        onSubmit={handleCreateProject}
      >
        <div className="field">
          <label className="field-label" htmlFor="ov-project-key">
            Project key
          </label>
          <input
            id="ov-project-key"
            className="input mono"
            value={projectKey}
            onChange={(e) => setProjectKey(e.target.value)}
            placeholder="PAYMENTS"
            required
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            autoFocus
          />
          <span className="field-hint">
            Unique stable identifier (1–128 characters).
          </span>
        </div>
        <div className="field">
          <label className="field-label" htmlFor="ov-project-name">
            Display name
          </label>
          <input
            id="ov-project-name"
            className="input"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            placeholder="Payments PDF Suite"
            required
          />
        </div>
      </form>
    </Modal>
  );

  if (!selectedProjectId) {
    return (
      <>
        <div className="page-header">
          <div>
            <h1>Overview</h1>
            <p className="page-subtitle">
              Track automation attempts and background PDF comparison verdicts
              separately.
            </p>
          </div>
        </div>
        <div className="sheet">
          <EmptyState
            title="No projects yet"
            description="Create a project to define your hierarchy, upload golden PDF baselines, and record comparison runs."
            action={
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setCreateOpen(true)}
              >
                <Plus size={15} />
                Create project
              </button>
            }
          />
        </div>
        {createModal}
      </>
    );
  }

  const auto = summary?.automation;
  const cmp = summary?.comparison;
  const autoPassRate =
    auto && auto.totalAttempts > 0 ? auto.passed / auto.totalAttempts : null;
  const flatNodes = summary ? flattenNodes(summary.nodes) : [];

  return (
    <>
      <div className="page-header">
        <div>
          <h1>{summary?.name ?? 'Overview'}</h1>
          <p className="page-subtitle">
            {summary ? (
              <>
                <span className="tag-chip">{summary.projectKey}</span>{' '}
                Automation status and PDF comparison verdicts update
                independently.
              </>
            ) : (
              'Loading project summary…'
            )}
          </p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => void loadData()}
            disabled={loading}
          >
            <RefreshCw size={14} strokeWidth={1.75} />
            Refresh
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => setCreateOpen(true)}
          >
            <Plus size={14} strokeWidth={1.75} />
            Project
          </button>
          <Link to="/runs" className="btn btn-primary">
            Run workflow
          </Link>
        </div>
      </div>

      <search>
        <div className="filter-bar">
          <div className="field" style={{ inlineSize: 200 }}>
            <label className="field-label" htmlFor="ov-env">
              Environment
            </label>
            <input
              id="ov-env"
              className="input"
              value={environment}
              onChange={(e) => setEnvironment(e.target.value)}
              placeholder="All environments"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>
          <label
            className="field-inline"
            style={{ paddingBlockEnd: 7, marginInlineStart: 4 }}
          >
            <input
              type="checkbox"
              className="checkbox"
              checked={includeArchived}
              onChange={(e) => setIncludeArchived(e.target.checked)}
            />
            Include archived
          </label>
        </div>
      </search>

      {error ? (
        <ErrorBanner message={error} onRetry={() => void loadData()} />
      ) : null}

      <section className="kpi-strip" aria-label="Project metrics">
        <div className="kpi-cell">
          <span className="kpi-label">Test cases</span>
          <span className="kpi-value">{summary?.testCaseCount ?? '—'}</span>
          <span className="kpi-meta">{flatNodes.length} hierarchy nodes</span>
        </div>
        <div className="kpi-cell">
          <span className="kpi-label">Automation pass rate</span>
          <span className="kpi-value">{formatPercent(autoPassRate)}</span>
          <span className="kpi-meta">
            {auto
              ? `${auto.passed} passed · ${auto.failed} failed · ${auto.running} running`
              : '—'}
          </span>
        </div>
        <div className="kpi-cell">
          <span className="kpi-label">Comparisons</span>
          <span className="kpi-value">{cmp?.totalComparisons ?? '—'}</span>
          <span className="kpi-meta">
            {cmp
              ? `${cmp.completed} done · ${cmp.queued + cmp.waiting + cmp.running} active · ${cmp.failed + cmp.timedOut} err`
              : '—'}
          </span>
        </div>
        <div className="kpi-cell">
          <span className="kpi-label">PDF match rate</span>
          <span className="kpi-value">
            {formatPercent(cmp?.matchRate ?? null)}
          </span>
          <span className="kpi-meta">
            {cmp ? `${cmp.match} match · ${cmp.mismatch} mismatch` : '—'}
          </span>
        </div>
      </section>

      <section className="sheet">
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">Hierarchy rollup</h2>
            <p className="sheet-desc">
              Select any node to inspect its filtered execution history.
            </p>
          </div>
          <Link to="/catalog" className="btn btn-ghost btn-sm">
            Manage catalog
          </Link>
        </div>
        {flatNodes.length === 0 ? (
          <EmptyState
            title="No hierarchy nodes"
            description="Define node types and tree nodes in Catalog to organize test cases and roll up results."
            action={
              <Link to="/catalog" className="btn btn-secondary btn-sm">
                Open catalog
              </Link>
            }
          />
        ) : (
          <div
            className="table-scroll"
            role="region"
            aria-label="Hierarchy rollup table"
            tabIndex={0}
          >
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Node</th>
                  <th scope="col">Level</th>
                  <th scope="col" className="col-num">
                    Cases
                  </th>
                  <th scope="col" className="col-num">
                    Attempts
                  </th>
                  <th scope="col" className="col-num">
                    Passed
                  </th>
                  <th scope="col" className="col-num">
                    Match
                  </th>
                  <th scope="col" className="col-num">
                    Mismatch
                  </th>
                  <th scope="col" className="col-num">
                    Match rate
                  </th>
                </tr>
              </thead>
              <tbody>
                {flatNodes.map(({ node, indent }) => (
                  <tr
                    key={node.id}
                    className="cell-click"
                    onClick={() =>
                      navigate(`/history?nodeId=${encodeURIComponent(node.id)}`)
                    }
                  >
                    <td>
                      <span className="tree-row-label">
                        <span
                          className="tree-indent"
                          style={{ inlineSize: indent * 18 }}
                        />
                        <Link
                          to={`/history?nodeId=${encodeURIComponent(node.id)}`}
                          className="row-link"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {node.name}
                        </Link>
                        {node.archivedAt ? (
                          <StatusPill status="archived" />
                        ) : null}
                      </span>
                    </td>
                    <td>
                      <span className="tag-chip">{node.typeLabel}</span>
                    </td>
                    <td className="col-num">{node.testCaseCount}</td>
                    <td className="col-num">{node.automation.totalAttempts}</td>
                    <td className="col-num">{node.automation.passed}</td>
                    <td className="col-num">{node.comparison.match}</td>
                    <td className="col-num">{node.comparison.mismatch}</td>
                    <td className="col-num">
                      {formatPercent(node.comparison.matchRate)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="sheet">
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">Recent attempts</h2>
            <p className="sheet-desc">
              Automation status, comparison status, and PDF verdict shown
              independently.
            </p>
          </div>
          <Link to="/history" className="btn btn-ghost btn-sm">
            View all history
          </Link>
        </div>
        {recent.length === 0 ? (
          <EmptyState
            title="No execution attempts yet"
            description="Launch the guided workflow runner or submit runs via the v1 HTTP API to populate live history."
            action={
              <Link to="/runs" className="btn btn-secondary btn-sm">
                Open runs & workflow
              </Link>
            }
          />
        ) : (
          <div
            className="table-scroll"
            role="region"
            aria-label="Recent attempts table"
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
                {recent.map((item) => {
                  const latestCmp = item.comparisons[0];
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
                        </span>
                      </td>
                      <td>
                        <span className="tag-chip">{item.environment}</span>
                      </td>
                      <td className="col-num">{item.attemptNumber}</td>
                      <td>
                        <StatusPill status={item.automationStatus} />
                      </td>
                      <td>
                        {latestCmp ? (
                          <Link to={`/comparisons/${latestCmp.id}`}>
                            <StatusPill status={latestCmp.comparisonStatus} />
                          </Link>
                        ) : (
                          <span style={{ color: 'var(--ink-muted)' }}>—</span>
                        )}
                      </td>
                      <td>
                        {latestCmp?.comparisonVerdict ? (
                          <StatusPill status={latestCmp.comparisonVerdict} />
                        ) : (
                          <span style={{ color: 'var(--ink-muted)' }}>—</span>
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
        )}
      </section>

      {createModal}
    </>
  );
}

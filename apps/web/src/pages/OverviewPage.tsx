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
import {
  formatDateTime,
  formatDuration,
  formatPercent,
  slugifyKey,
} from '../lib/format';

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
  const [projectName, setProjectName] = useState('');
  const [projectKey, setProjectKey] = useState('');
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
    const resolvedKey =
      projectKey.trim() ||
      slugifyKey(projectName, { separator: '_', uppercase: true });
    if (!resolvedKey) {
      toast('Please enter a valid project name', 'error');
      return;
    }
    setCreating(true);
    try {
      const created = await api.createResource<{ id: string }>('projects', {
        project_key: resolvedKey,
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

  const derivedKey = slugifyKey(projectName, {
    separator: '_',
    uppercase: true,
  });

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
          <label className="field-label" htmlFor="ov-project-name">
            Project name
          </label>
          <input
            id="ov-project-name"
            className="input"
            value={projectName}
            onChange={(e) => setProjectName(e.target.value)}
            placeholder="Payments PDF Suite"
            required
            autoFocus
          />
        </div>
        <details>
          <summary className="details-summary">Advanced</summary>
          <div className="field" style={{ marginBlockStart: 10 }}>
            <label className="field-label" htmlFor="ov-project-key">
              Project key (optional)
            </label>
            <input
              id="ov-project-key"
              className="input mono"
              value={projectKey}
              onChange={(e) => setProjectKey(e.target.value)}
              placeholder={derivedKey || 'PAYMENTS_PDF_SUITE'}
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
            />
            <span className="field-hint">
              Automatically created from the project name if left blank.
            </span>
          </div>
        </details>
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
              Track automated test runs and PDF comparison results in one place.
            </p>
          </div>
        </div>
        <div className="sheet">
          <EmptyState
            title="No projects yet"
            description="Create a project to organize test cases, upload approved PDFs, and monitor automated runs."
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
            Automated test results and PDF checks are tracked separately.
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
            New project
          </button>
          <Link to="/runs" className="btn btn-primary">
            View test runs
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
          <span className="kpi-meta">{flatNodes.length} sections</span>
        </div>
        <div className="kpi-cell">
          <span className="kpi-label">Tests passed</span>
          <span className="kpi-value">{formatPercent(autoPassRate)}</span>
          <span className="kpi-meta">
            {auto
              ? `${auto.passed} passed · ${auto.failed} failed · ${auto.running} running`
              : '—'}
          </span>
        </div>
        <div className="kpi-cell">
          <span className="kpi-label">PDFs checked</span>
          <span className="kpi-value">{cmp?.totalComparisons ?? '—'}</span>
          <span className="kpi-meta">
            {cmp
              ? `${cmp.completed} done · ${cmp.queued + cmp.waiting + cmp.running} in progress · ${cmp.failed + cmp.timedOut} issues`
              : '—'}
          </span>
        </div>
        <div className="kpi-cell">
          <span className="kpi-label">PDF match rate</span>
          <span className="kpi-value">
            {formatPercent(cmp?.matchRate ?? null)}
          </span>
          <span className="kpi-meta">
            {cmp ? `${cmp.match} matched · ${cmp.mismatch} with diffs` : '—'}
          </span>
        </div>
      </section>

      <section className="sheet">
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">Results by section</h2>
            <p className="sheet-desc">
              Select a section to see its test runs and PDF checks.
            </p>
          </div>
          <Link to="/catalog" className="btn btn-ghost btn-sm">
            Manage test cases
          </Link>
        </div>
        {flatNodes.length === 0 ? (
          <EmptyState
            title="No sections yet"
            description="Organize your test cases into sections under Test Cases to track results here."
            action={
              <Link to="/catalog" className="btn btn-secondary btn-sm">
                Open test cases
              </Link>
            }
          />
        ) : (
          <div
            className="table-scroll"
            role="region"
            aria-label="Results by section table"
            tabIndex={0}
          >
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Section</th>
                  <th scope="col">Level</th>
                  <th scope="col" className="col-num">
                    Cases
                  </th>
                  <th scope="col" className="col-num">
                    Runs
                  </th>
                  <th scope="col" className="col-num">
                    Passed
                  </th>
                  <th scope="col" className="col-num">
                    Matched
                  </th>
                  <th scope="col" className="col-num">
                    Differences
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
                      navigate(`/runs?nodeId=${encodeURIComponent(node.id)}`)
                    }
                  >
                    <td>
                      <span className="tree-row-label">
                        <span
                          className="tree-indent"
                          style={{ inlineSize: indent * 18 }}
                        />
                        <Link
                          to={`/runs?nodeId=${encodeURIComponent(node.id)}`}
                          className="row-link"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {node.name}
                        </Link>
                        {node.archivedAt ? (
                          <StatusPill status="archived" label="Archived" />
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
            <h2 className="sheet-title">Recent test runs</h2>
            <p className="sheet-desc">
              Test results and PDF comparison outcomes update independently.
            </p>
          </div>
          <Link to="/runs" className="btn btn-ghost btn-sm">
            View all runs
          </Link>
        </div>
        {recent.length === 0 ? (
          <EmptyState
            title="No test runs yet"
            description="Test runs appear here automatically as your automation framework sends results."
          />
        ) : (
          <div
            className="table-scroll"
            role="region"
            aria-label="Recent test runs table"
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
                {recent.map((item) => {
                  const latestCmp = item.comparisons[0];
                  return (
                    <tr
                      key={item.attemptId}
                      className="cell-click"
                      onClick={() => navigate(`/attempts/${item.attemptId}`)}
                    >
                      <td>
                        <Link
                          to={`/attempts/${item.attemptId}`}
                          className="row-link"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {item.testCaseName}
                        </Link>
                        {item.exampleKey ? (
                          <span className="row-sub">{item.exampleKey}</span>
                        ) : null}
                      </td>
                      <td>
                        <span className="tag-chip">{item.environment}</span>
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

import { Check, ExternalLink, Upload } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api } from '../api/client';
import type {
  ArtifactKind,
  BaselineSummary,
  BaselineVersion,
  BatchStatus,
  MvpRecord,
  StepStatus,
} from '../api/types';
import { CopyableId } from './CopyableId';
import { EmptyState } from './EmptyState';
import { FileDropzone } from './FileDropzone';
import { StatusPill } from './StatusPill';
import { useApp } from '../context/AppContext';
import { defaultDeadlineIso } from '../lib/format';

type StepKey =
  | 'batch'
  | 'run'
  | 'attempt'
  | 'steps'
  | 'docreq'
  | 'compare'
  | 'finishAttempt'
  | 'event'
  | 'evidence'
  | 'finishBatch';

const STEPS: Array<{ key: StepKey; label: string }> = [
  { key: 'batch', label: 'Execution batch' },
  { key: 'run', label: 'Scenario run' },
  { key: 'attempt', label: 'Scenario attempt' },
  { key: 'steps', label: 'Step results' },
  { key: 'docreq', label: 'Document request' },
  { key: 'compare', label: 'Queue comparison' },
  { key: 'finishAttempt', label: 'Finish attempt' },
  { key: 'event', label: 'Execution event' },
  { key: 'evidence', label: 'Evidence upload' },
  { key: 'finishBatch', label: 'Finish batch' },
];

export function WorkflowRunner() {
  const { selectedProjectId, toast } = useApp();
  const [step, setStep] = useState<StepKey>('batch');
  const [done, setDone] = useState<Set<StepKey>>(new Set());
  const [busy, setBusy] = useState(false);

  const [testCases, setTestCases] = useState<MvpRecord[]>([]);
  const [dataVersions, setDataVersions] = useState<MvpRecord[]>([]);
  const [baselines, setBaselines] = useState<BaselineSummary[]>([]);
  const [versions, setVersions] = useState<BaselineVersion[]>([]);

  // Created IDs chained across steps
  const [batchId, setBatchId] = useState('');
  const [scenarioRunId, setScenarioRunId] = useState('');
  const [attemptId, setAttemptId] = useState('');
  const [docRequestId, setDocRequestId] = useState('');
  const [comparisonRunId, setComparisonRunId] = useState('');

  // Form states
  const [externalRunId, setExternalRunId] = useState(
    () => `ui-run-${Date.now()}`,
  );
  const [framework, setFramework] = useState('cucumber-jvm');
  const [environment, setEnvironment] = useState('qa');
  const [gitCommit, setGitCommit] = useState('');

  const [testCaseId, setTestCaseId] = useState('');
  const [exampleKey, setExampleKey] = useState('row-1');
  const [externalExecId, setExternalExecId] = useState(
    () => `exec-${Date.now()}`,
  );
  const [tagsText, setTagsText] = useState('@smoke');

  const [attemptNumber, setAttemptNumber] = useState('1');
  const [dataVersionId, setDataVersionId] = useState('');
  const [stepSeq, setStepSeq] = useState('1');
  const [stepName, setStepName] = useState('Trigger PDF generation');
  const [stepStatus, setStepStatus] = useState<StepStatus>('passed');

  const [reqKey, setReqKey] = useState('doc-01');
  const [docType, setDocType] = useState('invoice');
  const [sourceRef, setSourceRef] = useState('sample-doc');
  const [deadlineAt, setDeadlineAt] = useState(() => defaultDeadlineIso(2));

  const [baselineId, setBaselineId] = useState('');
  const [baselineVersionId, setBaselineVersionId] = useState('');
  const [ignoreWhitespace, setIgnoreWhitespace] = useState(false);
  const [timeoutSeconds, setTimeoutSeconds] = useState('120');

  const [finishStatus, setFinishStatus] = useState<StepStatus>('passed');
  const [durationMs, setDurationMs] = useState('420');

  const [eventKey, setEventKey] = useState('evt-post-01');
  const [eventType, setEventType] = useState('comparison.queued');
  const [eventMeta, setEventMeta] = useState('{"note":"non-blocking handoff"}');

  const [evOwnerType, setEvOwnerType] = useState<
    'attempt' | 'document-request' | 'comparison-run'
  >('attempt');
  const [evOwnerOverride, setEvOwnerOverride] = useState('');
  const [evKind, setEvKind] = useState<ArtifactKind>('log');
  const [evFile, setEvFile] = useState<File | null>(null);

  const [batchFinishStatus, setBatchFinishStatus] =
    useState<Exclude<BatchStatus, 'running'>>('passed');

  useEffect(() => {
    if (!selectedProjectId) return;
    void Promise.all([
      api.listResource('test_cases', selectedProjectId),
      api.listResource('test_data_sets', selectedProjectId),
      api.listBaselines({ limit: 50 }),
    ]).then(async ([tcs, sets, bl]) => {
      setTestCases(tcs);
      setTestCaseId((cur) => cur || String(tcs[0]?.['id'] ?? ''));
      const verPages = await Promise.all(
        sets.map((s) =>
          api.listMvpHistory('test_data_versions', {
            dataSetId: String(s['id']),
            limit: 100,
          }),
        ),
      );
      setDataVersions(verPages.flatMap((p) => p.items));
      setBaselines(bl.items);
      const firstWithVer = bl.items.find((b) => b.latestVersion);
      setBaselineId((cur) => cur || firstWithVer?.id || bl.items[0]?.id || '');
    });
  }, [selectedProjectId]);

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

  if (!selectedProjectId) {
    return (
      <div className="sheet">
        <EmptyState
          title="Select a project first"
          description="Create or choose a project in the top bar to walk through the end-to-end ingestion workflow."
          action={
            <Link to="/catalog" className="btn btn-primary btn-sm">
              Open catalog
            </Link>
          }
        />
      </div>
    );
  }

  function markDone(k: StepKey, next?: StepKey) {
    setDone((prev) => new Set(prev).add(k));
    if (next) setStep(next);
  }

  async function runAction(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Request failed', 'error');
    } finally {
      setBusy(false);
    }
  }

  const stepIndex = STEPS.findIndex((s) => s.key === step);

  return (
    <div className="stepper-layout">
      <nav className="step-list" aria-label="Workflow steps">
        {STEPS.map((s, idx) => {
          const isDone = done.has(s.key);
          const isCurrent = s.key === step;
          return (
            <button
              key={s.key}
              type="button"
              className={`step-item${isDone ? ' step-done' : ''}`}
              aria-current={isCurrent ? 'step' : undefined}
              onClick={() => setStep(s.key)}
            >
              <span className="step-num" aria-hidden="true">
                {isDone ? <Check size={11} strokeWidth={2.5} /> : idx + 1}
              </span>
              <span>{s.label}</span>
            </button>
          );
        })}
      </nav>

      <section className="sheet">
        <div className="sheet-header">
          <div>
            <h2 className="sheet-title">
              {stepIndex + 1}. {STEPS[stepIndex]?.label}
            </h2>
            <p className="sheet-desc">
              Execute the live v1 ingestion contract step by step.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {attemptId ? (
              <Link
                to={`/attempts/${attemptId}`}
                className="btn btn-secondary btn-sm"
              >
                Open attempt
                <ExternalLink size={12} />
              </Link>
            ) : null}
            {comparisonRunId ? (
              <Link
                to={`/comparisons/${comparisonRunId}`}
                className="btn btn-secondary btn-sm"
              >
                Open comparison
                <ExternalLink size={12} />
              </Link>
            ) : null}
          </div>
        </div>

        <div className="sheet-body form-stack">
          {/* Active chain summary */}
          {batchId ||
          scenarioRunId ||
          attemptId ||
          docRequestId ||
          comparisonRunId ? (
            <div
              className="info-banner"
              style={{ flexWrap: 'wrap', gap: '6px 14px' }}
            >
              {batchId ? (
                <span>
                  batch <CopyableId value={batchId} />
                </span>
              ) : null}
              {scenarioRunId ? (
                <span>
                  run <CopyableId value={scenarioRunId} />
                </span>
              ) : null}
              {attemptId ? (
                <span>
                  attempt <CopyableId value={attemptId} />
                </span>
              ) : null}
              {docRequestId ? (
                <span>
                  docReq <CopyableId value={docRequestId} />
                </span>
              ) : null}
              {comparisonRunId ? (
                <span>
                  cmp <CopyableId value={comparisonRunId} />
                </span>
              ) : null}
            </div>
          ) : null}

          {step === 'batch' ? (
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  const row = await api.createResource<{ id: string }>(
                    'execution_batches',
                    {
                      project_id: selectedProjectId,
                      external_run_id: externalRunId.trim(),
                      framework: framework.trim(),
                      environment: environment.trim(),
                      ...(gitCommit.trim()
                        ? { git_commit: gitCommit.trim() }
                        : {}),
                    },
                  );
                  setBatchId(row.id);
                  toast('Execution batch ready');
                  markDone('batch', 'run');
                });
              }}
            >
              <div className="form-grid">
                <div className="field">
                  <label className="field-label" htmlFor="wf-ext-run">
                    External run ID
                  </label>
                  <input
                    id="wf-ext-run"
                    className="input mono"
                    value={externalRunId}
                    onChange={(e) => setExternalRunId(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-env">
                    Environment
                  </label>
                  <input
                    id="wf-env"
                    className="input"
                    value={environment}
                    onChange={(e) => setEnvironment(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-fw">
                    Framework
                  </label>
                  <input
                    id="wf-fw"
                    className="input mono"
                    value={framework}
                    onChange={(e) => setFramework(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-commit">
                    Git commit (optional)
                  </label>
                  <input
                    id="wf-commit"
                    className="input mono"
                    value={gitCommit}
                    onChange={(e) => setGitCommit(e.target.value)}
                    placeholder="abc1234"
                  />
                </div>
              </div>
              <div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy}
                >
                  Create execution batch
                </button>
              </div>
            </form>
          ) : null}

          {step === 'run' ? (
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  const row = await api.createResource<{ id: string }>(
                    'scenario_runs',
                    {
                      project_id: selectedProjectId,
                      batch_id: batchId.trim(),
                      test_case_id: testCaseId,
                      external_execution_id: externalExecId.trim(),
                      ...(exampleKey.trim()
                        ? { example_key: exampleKey.trim() }
                        : {}),
                      tags: tagsText
                        .split(',')
                        .map((t) => t.trim())
                        .filter(Boolean),
                    },
                  );
                  setScenarioRunId(row.id);
                  toast('Scenario run created');
                  markDone('run', 'attempt');
                });
              }}
            >
              <div className="form-grid">
                <div className="field">
                  <label className="field-label" htmlFor="wf-batch-id">
                    Batch ID
                  </label>
                  <input
                    id="wf-batch-id"
                    className="input mono"
                    value={batchId}
                    onChange={(e) => setBatchId(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-tc">
                    Test case
                  </label>
                  <select
                    id="wf-tc"
                    className="select"
                    value={testCaseId}
                    onChange={(e) => setTestCaseId(e.target.value)}
                    required
                  >
                    {testCases.map((tc) => (
                      <option key={String(tc['id'])} value={String(tc['id'])}>
                        {String(tc['name'])} ({String(tc['case_key'])})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-exec-id">
                    External execution ID
                  </label>
                  <input
                    id="wf-exec-id"
                    className="input mono"
                    value={externalExecId}
                    onChange={(e) => setExternalExecId(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-example">
                    Example key (outline row)
                  </label>
                  <input
                    id="wf-example"
                    className="input mono"
                    value={exampleKey}
                    onChange={(e) => setExampleKey(e.target.value)}
                  />
                </div>
                <div className="field span-2">
                  <label className="field-label" htmlFor="wf-tags">
                    Tags (comma separated)
                  </label>
                  <input
                    id="wf-tags"
                    className="input mono"
                    value={tagsText}
                    onChange={(e) => setTagsText(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || !testCaseId}
                >
                  Create scenario run
                </button>
              </div>
            </form>
          ) : null}

          {step === 'attempt' ? (
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  const row = await api.createResource<{ id: string }>(
                    'scenario_attempts',
                    {
                      scenario_run_id: scenarioRunId.trim(),
                      attempt_number: Number(attemptNumber),
                      ...(dataVersionId
                        ? { data_version_id: dataVersionId }
                        : {}),
                    },
                  );
                  setAttemptId(row.id);
                  toast('Scenario attempt started');
                  markDone('attempt', 'steps');
                });
              }}
            >
              <div className="form-grid">
                <div className="field">
                  <label className="field-label" htmlFor="wf-sr-id">
                    Scenario run ID
                  </label>
                  <input
                    id="wf-sr-id"
                    className="input mono"
                    value={scenarioRunId}
                    onChange={(e) => setScenarioRunId(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-att-num">
                    Attempt number
                  </label>
                  <input
                    id="wf-att-num"
                    className="input num"
                    type="number"
                    min={1}
                    value={attemptNumber}
                    onChange={(e) => setAttemptNumber(e.target.value)}
                    required
                  />
                </div>
                <div className="field span-2">
                  <label className="field-label" htmlFor="wf-att-dv">
                    Test data version (optional)
                  </label>
                  <select
                    id="wf-att-dv"
                    className="select"
                    value={dataVersionId}
                    onChange={(e) => setDataVersionId(e.target.value)}
                  >
                    <option value="">None</option>
                    {dataVersions.map((dv) => {
                      const id = String(dv['id'] ?? '');
                      return (
                        <option key={id} value={id}>
                          v{String(dv['version'] ?? '')} (
                          {String(dv['schema_version'] ?? '')}) ·{' '}
                          {id.slice(0, 8)}
                        </option>
                      );
                    })}
                  </select>
                </div>
              </div>
              <div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy}
                >
                  Start attempt
                </button>
              </div>
            </form>
          ) : null}

          {step === 'steps' ? (
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  await api.createResource('step_results', {
                    attempt_id: attemptId.trim(),
                    sequence_no: Number(stepSeq),
                    name: stepName.trim(),
                    status: stepStatus,
                    duration_ms: 140,
                  });
                  toast(`Step #${stepSeq} recorded`);
                  setStepSeq(String(Number(stepSeq) + 1));
                  markDone('steps');
                });
              }}
            >
              <div className="form-grid">
                <div className="field">
                  <label className="field-label" htmlFor="wf-step-att">
                    Attempt ID
                  </label>
                  <input
                    id="wf-step-att"
                    className="input mono"
                    value={attemptId}
                    onChange={(e) => setAttemptId(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-step-seq">
                    Sequence #
                  </label>
                  <input
                    id="wf-step-seq"
                    className="input num"
                    type="number"
                    min={0}
                    value={stepSeq}
                    onChange={(e) => setStepSeq(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-step-name">
                    Step name
                  </label>
                  <input
                    id="wf-step-name"
                    className="input"
                    value={stepName}
                    onChange={(e) => setStepName(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-step-status">
                    Status
                  </label>
                  <select
                    id="wf-step-status"
                    className="select"
                    value={stepStatus}
                    onChange={(e) =>
                      setStepStatus(e.target.value as StepStatus)
                    }
                  >
                    <option value="passed">passed</option>
                    <option value="failed">failed</option>
                    <option value="blocked">blocked</option>
                    <option value="skipped">skipped</option>
                  </select>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy}
                >
                  Record step
                </button>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setStep('docreq')}
                >
                  Next: Document request
                </button>
              </div>
            </form>
          ) : null}

          {step === 'docreq' ? (
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  const row = await api.createResource<{ id: string }>(
                    'document_requests',
                    {
                      attempt_id: attemptId.trim(),
                      request_key: reqKey.trim(),
                      document_type: docType.trim(),
                      source_type: 'local',
                      source_reference: sourceRef.trim(),
                      mode: 'fetch-only',
                      deadline_at: deadlineAt.trim(),
                    },
                  );
                  setDocRequestId(row.id);
                  toast('Document request created');
                  markDone('docreq', 'compare');
                });
              }}
            >
              <div className="form-grid">
                <div className="field">
                  <label className="field-label" htmlFor="wf-dr-att">
                    Attempt ID
                  </label>
                  <input
                    id="wf-dr-att"
                    className="input mono"
                    value={attemptId}
                    onChange={(e) => setAttemptId(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-dr-key">
                    Request key
                  </label>
                  <input
                    id="wf-dr-key"
                    className="input mono"
                    value={reqKey}
                    onChange={(e) => setReqKey(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-dr-type">
                    Document type
                  </label>
                  <input
                    id="wf-dr-type"
                    className="input mono"
                    value={docType}
                    onChange={(e) => setDocType(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-dr-ref">
                    Local document ID
                  </label>
                  <input
                    id="wf-dr-ref"
                    className="input mono"
                    value={sourceRef}
                    onChange={(e) => setSourceRef(e.target.value)}
                    placeholder="sample-doc"
                    required
                  />
                </div>
                <div className="field span-2">
                  <label className="field-label" htmlFor="wf-dr-deadline">
                    Deadline (ISO-8601 UTC)
                  </label>
                  <input
                    id="wf-dr-deadline"
                    className="input mono"
                    value={deadlineAt}
                    onChange={(e) => setDeadlineAt(e.target.value)}
                    required
                  />
                </div>
              </div>
              <div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy}
                >
                  Create document request
                </button>
              </div>
            </form>
          ) : null}

          {step === 'compare' ? (
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  const run = await api.submitComparisonRun({
                    baselineVersionId,
                    source: { type: 'local', documentId: sourceRef.trim() },
                    comparisonOptions: { ignoreWhitespace },
                    timeoutSeconds: Number(timeoutSeconds),
                    ...(attemptId ? { scenarioAttemptId: attemptId } : {}),
                    ...(docRequestId
                      ? { documentRequestId: docRequestId }
                      : {}),
                  });
                  setComparisonRunId(run.id);
                  toast(`Comparison run queued (${run.status})`);
                  markDone('compare', 'finishAttempt');
                });
              }}
            >
              <div className="form-grid">
                <div className="field">
                  <label className="field-label" htmlFor="wf-bl">
                    Baseline
                  </label>
                  <select
                    id="wf-bl"
                    className="select"
                    value={baselineId}
                    onChange={(e) => setBaselineId(e.target.value)}
                    required
                  >
                    <option value="">Select baseline…</option>
                    {baselines.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.versionCount} rev)
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-bv">
                    Pinned baseline version
                  </label>
                  <select
                    id="wf-bv"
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
                  <label className="field-label" htmlFor="wf-cmp-doc">
                    Local document ID
                  </label>
                  <input
                    id="wf-cmp-doc"
                    className="input mono"
                    value={sourceRef}
                    onChange={(e) => setSourceRef(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-cmp-to">
                    Timeout (seconds)
                  </label>
                  <input
                    id="wf-cmp-to"
                    className="input num"
                    type="number"
                    min={10}
                    max={3600}
                    value={timeoutSeconds}
                    onChange={(e) => setTimeoutSeconds(e.target.value)}
                    required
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
              <div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || !baselineVersionId}
                >
                  Queue comparison run
                </button>
              </div>
            </form>
          ) : null}

          {step === 'finishAttempt' ? (
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  await api.finishAttempt(
                    attemptId.trim(),
                    finishStatus,
                    durationMs ? Number(durationMs) : undefined,
                  );
                  toast(`Attempt finished as ${finishStatus}`);
                  markDone('finishAttempt', 'event');
                });
              }}
            >
              <p className="field-hint">
                Finish the scenario attempt immediately — it does{' '}
                <strong>not</strong> wait for the batch or background PDF
                comparison worker.
              </p>
              <div className="form-grid">
                <div className="field">
                  <label className="field-label" htmlFor="wf-fa-status">
                    Final automation status
                  </label>
                  <select
                    id="wf-fa-status"
                    className="select"
                    value={finishStatus}
                    onChange={(e) =>
                      setFinishStatus(e.target.value as StepStatus)
                    }
                  >
                    <option value="passed">passed</option>
                    <option value="failed">failed</option>
                    <option value="blocked">blocked</option>
                    <option value="skipped">skipped</option>
                  </select>
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-fa-dur">
                    Duration (ms)
                  </label>
                  <input
                    id="wf-fa-dur"
                    className="input num"
                    type="number"
                    min={0}
                    value={durationMs}
                    onChange={(e) => setDurationMs(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || !attemptId}
                >
                  Finish attempt now
                </button>
              </div>
            </form>
          ) : null}

          {step === 'event' ? (
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  const safeMetadata = JSON.parse(eventMeta) as Record<
                    string,
                    unknown
                  >;
                  await api.createResource('execution_events', {
                    attempt_id: attemptId.trim(),
                    event_key: eventKey.trim(),
                    event_type: eventType.trim(),
                    safe_metadata: safeMetadata,
                  });
                  toast('Execution event appended');
                  markDone('event', 'evidence');
                });
              }}
            >
              <p className="field-hint">
                Events can be appended even after an attempt has finished.
              </p>
              <div className="form-grid">
                <div className="field">
                  <label className="field-label" htmlFor="wf-ev-key">
                    Event key
                  </label>
                  <input
                    id="wf-ev-key"
                    className="input mono"
                    value={eventKey}
                    onChange={(e) => setEventKey(e.target.value)}
                    required
                  />
                </div>
                <div className="field">
                  <label className="field-label" htmlFor="wf-ev-type">
                    Event type
                  </label>
                  <input
                    id="wf-ev-type"
                    className="input mono"
                    value={eventType}
                    onChange={(e) => setEventType(e.target.value)}
                    required
                  />
                </div>
                <div className="field span-2">
                  <label className="field-label" htmlFor="wf-ev-meta">
                    Safe metadata JSON
                  </label>
                  <textarea
                    id="wf-ev-meta"
                    className="textarea"
                    value={eventMeta}
                    onChange={(e) => setEventMeta(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || !attemptId}
                >
                  Append event
                </button>
              </div>
            </form>
          ) : null}

          {step === 'evidence'
            ? (() => {
                const derivedOwnerId =
                  evOwnerType === 'attempt'
                    ? attemptId
                    : evOwnerType === 'document-request'
                      ? docRequestId
                      : comparisonRunId;
                const effectiveOwnerId = (
                  evOwnerOverride.trim() || derivedOwnerId
                ).trim();
                return (
                  <form
                    className="form-stack"
                    onSubmit={(e) => {
                      e.preventDefault();
                      if (!evFile || !effectiveOwnerId) return;
                      void runAction(async () => {
                        await api.uploadEvidence(
                          evOwnerType,
                          effectiveOwnerId,
                          evKind,
                          evFile,
                        );
                        toast('Evidence uploaded');
                        setEvFile(null);
                        markDone('evidence', 'finishBatch');
                      });
                    }}
                  >
                    <div className="form-grid">
                      <div className="field">
                        <label className="field-label" htmlFor="wf-e-owner">
                          Owner
                        </label>
                        <select
                          id="wf-e-owner"
                          className="select"
                          value={evOwnerType}
                          onChange={(e) =>
                            setEvOwnerType(
                              e.target.value as
                                | 'attempt'
                                | 'document-request'
                                | 'comparison-run',
                            )
                          }
                        >
                          <option value="attempt">attempt</option>
                          <option value="document-request">
                            document-request
                          </option>
                          <option value="comparison-run">comparison-run</option>
                        </select>
                      </div>
                      <div className="field">
                        <label className="field-label" htmlFor="wf-e-kind">
                          Artifact kind
                        </label>
                        <select
                          id="wf-e-kind"
                          className="select"
                          value={evKind}
                          onChange={(e) =>
                            setEvKind(e.target.value as ArtifactKind)
                          }
                        >
                          <option value="log">log</option>
                          <option value="pdf">pdf</option>
                          <option value="report">report</option>
                          <option value="screenshot">screenshot</option>
                          <option value="payload">payload</option>
                          <option value="other">other</option>
                        </select>
                      </div>
                      <div className="field span-2">
                        <label className="field-label" htmlFor="wf-e-owner-id">
                          Owner ID (optional override)
                        </label>
                        <input
                          id="wf-e-owner-id"
                          className="input mono"
                          value={evOwnerOverride}
                          onChange={(e) => setEvOwnerOverride(e.target.value)}
                          placeholder={
                            derivedOwnerId ||
                            'Create previous step or paste UUID'
                          }
                        />
                        {!effectiveOwnerId ? (
                          <span
                            style={{
                              fontSize: 12,
                              color: 'var(--ink-secondary)',
                            }}
                          >
                            Enter a {evOwnerType} UUID or complete the earlier
                            step first.
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <FileDropzone
                      label="Select evidence file"
                      file={evFile}
                      onSelect={setEvFile}
                    />
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="submit"
                        className="btn btn-primary"
                        disabled={busy || !evFile || !effectiveOwnerId}
                      >
                        <Upload size={14} />
                        Upload evidence
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => setStep('finishBatch')}
                      >
                        Skip to finish batch
                      </button>
                    </div>
                  </form>
                );
              })()
            : null}

          {step === 'finishBatch' ? (
            <form
              className="form-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void runAction(async () => {
                  await api.finishBatch(batchId.trim(), batchFinishStatus);
                  toast(`Batch finished as ${batchFinishStatus}`);
                  markDone('finishBatch');
                });
              }}
            >
              <div className="field" style={{ maxInlineSize: 240 }}>
                <label className="field-label" htmlFor="wf-fb-status">
                  Batch status
                </label>
                <select
                  id="wf-fb-status"
                  className="select"
                  value={batchFinishStatus}
                  onChange={(e) =>
                    setBatchFinishStatus(
                      e.target.value as Exclude<BatchStatus, 'running'>,
                    )
                  }
                >
                  <option value="passed">passed</option>
                  <option value="failed">failed</option>
                  <option value="cancelled">cancelled</option>
                </select>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={busy || !batchId}
                >
                  Finish batch
                </button>
                {done.has('finishBatch') ? (
                  <StatusPill status={batchFinishStatus} />
                ) : null}
              </div>
            </form>
          ) : null}
        </div>
      </section>
    </div>
  );
}

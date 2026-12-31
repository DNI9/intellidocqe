CREATE INDEX execution_batches_project_env_idx
  ON intellidocqe.execution_batches (project_id, environment, started_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX execution_batches_project_status_idx
  ON intellidocqe.execution_batches (project_id, status, started_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX scenario_runs_case_started_idx
  ON intellidocqe.scenario_runs (test_case_id, started_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX comparison_runs_attempt_created_idx
  ON intellidocqe.comparison_runs (scenario_attempt_id, created_at DESC, id DESC)
  WHERE scenario_attempt_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX execution_events_attempt_type_idx
  ON intellidocqe.execution_events (attempt_id, event_type, occurred_at DESC, id DESC);

ALTER TABLE intellidocqe.comparison_runs
  ADD COLUMN lease_owner text CHECK (lease_owner IS NULL OR btrim(lease_owner) <> ''),
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_expires_at timestamptz,
  ADD COLUMN attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  ADD COLUMN last_error_code text CHECK (last_error_code IS NULL OR btrim(last_error_code) <> ''),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  ADD CONSTRAINT comparison_runs_lease_pair_check CHECK (
    (lease_owner IS NULL) = (lease_token IS NULL)
    AND (lease_owner IS NULL) = (lease_expires_at IS NULL)
  ),
  ADD CONSTRAINT comparison_runs_terminal_no_lease_check CHECK (
    status NOT IN ('completed', 'failed', 'timed_out') OR lease_token IS NULL
  );
--> statement-breakpoint
CREATE INDEX comparison_runs_due_work_idx
  ON intellidocqe.comparison_runs ((COALESCE(next_poll_at, created_at)), created_at, id)
  WHERE status IN ('queued', 'waiting');
--> statement-breakpoint
CREATE INDEX comparison_runs_stale_lease_idx
  ON intellidocqe.comparison_runs (lease_expires_at, id)
  WHERE status IN ('queued', 'waiting', 'running');

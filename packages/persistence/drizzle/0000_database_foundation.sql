CREATE SCHEMA intellidocqe;
--> statement-breakpoint
CREATE TABLE intellidocqe.artifacts (
  id uuid PRIMARY KEY,
  storage_key text NOT NULL UNIQUE CHECK (btrim(storage_key) <> ''),
  sha256 text NOT NULL CHECK (sha256 ~ '^[0-9a-f]{64}$'),
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
--> statement-breakpoint
CREATE TABLE intellidocqe.baselines (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (btrim(name) <> ''),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
--> statement-breakpoint
CREATE TABLE intellidocqe.baseline_versions (
  id uuid PRIMARY KEY,
  baseline_id uuid NOT NULL REFERENCES intellidocqe.baselines(id),
  version integer NOT NULL CHECK (version > 0),
  artifact_id uuid NOT NULL REFERENCES intellidocqe.artifacts(id),
  approved_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  UNIQUE (baseline_id, version)
);
--> statement-breakpoint
CREATE TABLE intellidocqe.comparison_runs (
  id uuid PRIMARY KEY,
  baseline_version_id uuid NOT NULL REFERENCES intellidocqe.baseline_versions(id),
  source_reference text NOT NULL CHECK (
    char_length(source_reference) BETWEEN 1 AND 512 AND btrim(source_reference) <> ''
  ),
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
  status text NOT NULL DEFAULT 'queued' CHECK (
    status IN ('queued', 'waiting', 'running', 'completed', 'failed', 'timed_out')
  ),
  verdict text CHECK (verdict IN ('match', 'mismatch')),
  deadline_at timestamptz NOT NULL,
  next_poll_at timestamptz,
  poll_attempts integer NOT NULL DEFAULT 0 CHECK (poll_attempts >= 0),
  generated_artifact_id uuid REFERENCES intellidocqe.artifacts(id),
  report_artifact_id uuid REFERENCES intellidocqe.artifacts(id),
  summary jsonb CHECK (jsonb_typeof(summary) = 'object'),
  failure_code text CHECK (btrim(failure_code) <> ''),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  finished_at timestamptz,
  CHECK (deadline_at > created_at),
  CHECK ((status = 'waiting') = (next_poll_at IS NOT NULL)),
  CHECK (next_poll_at BETWEEN created_at AND deadline_at),
  CHECK ((status IN ('completed', 'failed', 'timed_out')) = (finished_at IS NOT NULL)),
  CHECK (finished_at >= created_at),
  CHECK ((status = 'completed') = (verdict IS NOT NULL)),
  CHECK (status <> 'completed' OR generated_artifact_id IS NOT NULL),
  CHECK (status = 'completed' OR (summary IS NULL AND report_artifact_id IS NULL)),
  CHECK ((status IN ('failed', 'timed_out')) = (failure_code IS NOT NULL))
);
--> statement-breakpoint
CREATE FUNCTION intellidocqe.reject_immutable_update() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Cannot update immutable row in %', TG_TABLE_NAME USING ERRCODE = '23514';
END;
$$;
--> statement-breakpoint
CREATE TRIGGER immutable_artifacts BEFORE UPDATE ON intellidocqe.artifacts
  FOR EACH ROW EXECUTE FUNCTION intellidocqe.reject_immutable_update();
--> statement-breakpoint
CREATE TRIGGER immutable_baseline_versions BEFORE UPDATE ON intellidocqe.baseline_versions
  FOR EACH ROW EXECUTE FUNCTION intellidocqe.reject_immutable_update();
--> statement-breakpoint
CREATE FUNCTION intellidocqe.protect_run_history() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.baseline_version_id, NEW.source_reference, NEW.settings, NEW.created_at, NEW.deadline_at)
     IS DISTINCT FROM
     (OLD.id, OLD.baseline_version_id, OLD.source_reference, OLD.settings, OLD.created_at, OLD.deadline_at)
     OR (OLD.generated_artifact_id IS NOT NULL AND NEW.generated_artifact_id IS DISTINCT FROM OLD.generated_artifact_id)
     OR OLD.status IN ('completed', 'failed', 'timed_out') THEN
    RAISE EXCEPTION 'Cannot rewrite comparison inputs or a terminal run' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER immutable_run_history BEFORE UPDATE ON intellidocqe.comparison_runs
  FOR EACH ROW EXECUTE FUNCTION intellidocqe.protect_run_history();
--> statement-breakpoint
CREATE INDEX comparison_runs_created_idx ON intellidocqe.comparison_runs (created_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX comparison_runs_baseline_version_idx ON intellidocqe.comparison_runs (baseline_version_id);

CREATE TABLE intellidocqe.test_data_sets (
 id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES intellidocqe.projects(id), data_key text NOT NULL, name text NOT NULL,
 UNIQUE(project_id,data_key), UNIQUE(id,project_id)
);
--> statement-breakpoint
CREATE TABLE intellidocqe.test_data_versions (
 id uuid PRIMARY KEY, data_set_id uuid NOT NULL REFERENCES intellidocqe.test_data_sets(id), version integer NOT NULL CHECK(version>0),
 payload_artifact_id uuid REFERENCES intellidocqe.artifacts(id), payload_sha256 text NOT NULL CHECK(payload_sha256 ~ '^[0-9a-f]{64}$'),
 schema_version text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(data_set_id,version)
);
--> statement-breakpoint
CREATE TABLE intellidocqe.execution_batches (
 id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES intellidocqe.projects(id), external_run_id text NOT NULL,
 framework text NOT NULL, environment text NOT NULL, git_commit text, status text NOT NULL DEFAULT 'running' CHECK(status IN ('running','passed','failed','cancelled')),
 started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, UNIQUE(project_id,external_run_id), UNIQUE(id,project_id),
 CHECK ((status='running')=(finished_at IS NULL))
);
--> statement-breakpoint
CREATE TABLE intellidocqe.scenario_runs (
 id uuid PRIMARY KEY, project_id uuid NOT NULL, batch_id uuid NOT NULL, test_case_id uuid NOT NULL,
 example_key text NOT NULL DEFAULT '', external_execution_id text NOT NULL,
 started_at timestamptz NOT NULL DEFAULT now(), UNIQUE(batch_id,external_execution_id),
 FOREIGN KEY(batch_id,project_id) REFERENCES intellidocqe.execution_batches(id,project_id),
 FOREIGN KEY(test_case_id,project_id) REFERENCES intellidocqe.test_cases(id,project_id)
);
--> statement-breakpoint
CREATE TABLE intellidocqe.scenario_attempts (
 id uuid PRIMARY KEY, scenario_run_id uuid NOT NULL REFERENCES intellidocqe.scenario_runs(id), attempt_number integer NOT NULL CHECK(attempt_number>0),
 data_version_id uuid REFERENCES intellidocqe.test_data_versions(id), status text NOT NULL DEFAULT 'running' CHECK(status IN ('running','passed','failed','blocked','skipped')),
 started_at timestamptz NOT NULL DEFAULT now(), finished_at timestamptz, UNIQUE(scenario_run_id,attempt_number),
 CHECK ((status='running')=(finished_at IS NULL))
);
--> statement-breakpoint
CREATE TABLE intellidocqe.step_results (
 id uuid PRIMARY KEY, attempt_id uuid NOT NULL REFERENCES intellidocqe.scenario_attempts(id), sequence_no integer NOT NULL CHECK(sequence_no>=0),
 name text NOT NULL, status text NOT NULL CHECK(status IN ('passed','failed','skipped','blocked')),
 duration_ms bigint CHECK(duration_ms>=0), error_message text, UNIQUE(attempt_id,sequence_no)
);
--> statement-breakpoint
CREATE TABLE intellidocqe.execution_events (
 id uuid PRIMARY KEY, attempt_id uuid NOT NULL REFERENCES intellidocqe.scenario_attempts(id), event_key text NOT NULL, event_type text NOT NULL,
 safe_metadata jsonb NOT NULL DEFAULT '{}'::jsonb CHECK(jsonb_typeof(safe_metadata)='object'), occurred_at timestamptz NOT NULL DEFAULT now(), UNIQUE(attempt_id,event_key)
);
--> statement-breakpoint
CREATE FUNCTION intellidocqe.validate_attempt_data_project() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.data_version_id IS NOT NULL AND NOT EXISTS (
 SELECT 1 FROM intellidocqe.scenario_runs r
 JOIN intellidocqe.test_data_versions v ON v.id=NEW.data_version_id
 JOIN intellidocqe.test_data_sets s ON s.id=v.data_set_id
 WHERE r.id=NEW.scenario_run_id AND r.project_id=s.project_id
 ) THEN RAISE EXCEPTION 'Test data version belongs to another project' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER attempt_data_project BEFORE INSERT OR UPDATE ON intellidocqe.scenario_attempts FOR EACH ROW EXECUTE FUNCTION intellidocqe.validate_attempt_data_project();
--> statement-breakpoint
CREATE FUNCTION intellidocqe.protect_test_data_version() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Test data versions are immutable' USING ERRCODE='23514';
END; $$;
--> statement-breakpoint
CREATE TRIGGER immutable_test_data_version BEFORE UPDATE OR DELETE ON intellidocqe.test_data_versions FOR EACH ROW EXECUTE FUNCTION intellidocqe.protect_test_data_version();
--> statement-breakpoint
CREATE FUNCTION intellidocqe.protect_attempt_inputs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.scenario_run_id,NEW.attempt_number,NEW.data_version_id,NEW.started_at) IS DISTINCT FROM
    (OLD.scenario_run_id,OLD.attempt_number,OLD.data_version_id,OLD.started_at) THEN
   RAISE EXCEPTION 'Scenario attempt inputs are immutable' USING ERRCODE='23514';
 END IF;
 IF OLD.status <> 'running' AND NEW IS DISTINCT FROM OLD THEN
   RAISE EXCEPTION 'Terminal attempt is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER immutable_attempt_inputs BEFORE UPDATE ON intellidocqe.scenario_attempts FOR EACH ROW EXECUTE FUNCTION intellidocqe.protect_attempt_inputs();

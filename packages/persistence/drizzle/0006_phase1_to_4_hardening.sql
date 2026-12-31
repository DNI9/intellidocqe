CREATE OR REPLACE FUNCTION intellidocqe.validate_project_node() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE node_depth integer; parent_depth integer; seen_cycle boolean;
BEGIN
 SELECT depth INTO node_depth FROM intellidocqe.project_node_types WHERE id=NEW.node_type_id AND project_id=NEW.project_id;
 IF node_depth IS NULL THEN RAISE EXCEPTION 'Node type must belong to project' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND NEW.node_type_id IS DISTINCT FROM OLD.node_type_id AND EXISTS (
   SELECT 1 FROM intellidocqe.project_nodes WHERE parent_id=OLD.id
 ) THEN
   RAISE EXCEPTION 'Cannot change node type of a node with children' USING ERRCODE='23514';
 END IF;
 IF NEW.parent_id IS NULL THEN
   IF node_depth <> 1 THEN RAISE EXCEPTION 'Root node must have depth 1' USING ERRCODE='23514'; END IF;
 ELSE
   SELECT t.depth INTO parent_depth FROM intellidocqe.project_nodes p JOIN intellidocqe.project_node_types t ON t.id=p.node_type_id WHERE p.id=NEW.parent_id AND p.project_id=NEW.project_id;
   IF parent_depth IS NULL OR node_depth <> parent_depth+1 THEN RAISE EXCEPTION 'Invalid hierarchy depth' USING ERRCODE='23514'; END IF;
   WITH RECURSIVE ancestors(id,parent_id) AS (
     SELECT id,parent_id FROM intellidocqe.project_nodes WHERE id=NEW.parent_id
     UNION ALL SELECT p.id,p.parent_id FROM intellidocqe.project_nodes p JOIN ancestors a ON p.id=a.parent_id
   ) SELECT EXISTS(SELECT 1 FROM ancestors WHERE id=NEW.id) INTO seen_cycle;
   IF seen_cycle THEN RAISE EXCEPTION 'Hierarchy cycle' USING ERRCODE='23514'; END IF;
 END IF;
 RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE INDEX test_cases_project_node_idx ON intellidocqe.test_cases(project_id, node_id);
--> statement-breakpoint
ALTER TABLE intellidocqe.execution_batches
  ADD COLUMN ci_id text CHECK (ci_id IS NULL OR btrim(ci_id) <> '');
--> statement-breakpoint
ALTER TABLE intellidocqe.scenario_runs
  ADD COLUMN tags jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(tags) = 'array');
--> statement-breakpoint
ALTER TABLE intellidocqe.scenario_attempts
  ADD COLUMN duration_ms bigint CHECK (duration_ms IS NULL OR duration_ms >= 0);
--> statement-breakpoint
CREATE FUNCTION intellidocqe.protect_execution_batch_inputs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.id, NEW.project_id, NEW.external_run_id, NEW.framework, NEW.environment, NEW.git_commit, NEW.ci_id, NEW.started_at)
     IS DISTINCT FROM
     (OLD.id, OLD.project_id, OLD.external_run_id, OLD.framework, OLD.environment, OLD.git_commit, OLD.ci_id, OLD.started_at) THEN
    RAISE EXCEPTION 'Execution batch inputs are immutable' USING ERRCODE='23514';
  END IF;
  IF OLD.status <> 'running' AND NEW IS DISTINCT FROM OLD THEN
    RAISE EXCEPTION 'Terminal execution batch is immutable' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER immutable_execution_batch_inputs BEFORE UPDATE ON intellidocqe.execution_batches
  FOR EACH ROW EXECUTE FUNCTION intellidocqe.protect_execution_batch_inputs();
--> statement-breakpoint
CREATE TRIGGER immutable_scenario_runs BEFORE UPDATE ON intellidocqe.scenario_runs
  FOR EACH ROW EXECUTE FUNCTION intellidocqe.reject_immutable_update();
--> statement-breakpoint
CREATE TRIGGER immutable_step_results BEFORE UPDATE ON intellidocqe.step_results
  FOR EACH ROW EXECUTE FUNCTION intellidocqe.reject_immutable_update();
--> statement-breakpoint
CREATE TRIGGER immutable_execution_events BEFORE UPDATE ON intellidocqe.execution_events
  FOR EACH ROW EXECUTE FUNCTION intellidocqe.reject_immutable_update();
--> statement-breakpoint
CREATE INDEX execution_batches_project_started_idx ON intellidocqe.execution_batches(project_id, started_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX scenario_runs_project_started_idx ON intellidocqe.scenario_runs(project_id, started_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX scenario_runs_batch_started_idx ON intellidocqe.scenario_runs(batch_id, started_at DESC, id DESC);
--> statement-breakpoint
CREATE INDEX execution_events_attempt_occurred_idx ON intellidocqe.execution_events(attempt_id, occurred_at DESC, id DESC);
--> statement-breakpoint
ALTER TABLE intellidocqe.document_requests
  ADD COLUMN payload_hash text CHECK (payload_hash IS NULL OR payload_hash ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT document_requests_source_type_check CHECK (source_type = 'local');
--> statement-breakpoint
CREATE OR REPLACE FUNCTION intellidocqe.protect_document_request_inputs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.attempt_id,NEW.request_key,NEW.document_type,NEW.source_type,NEW.source_reference,
     NEW.mode,NEW.payload_artifact_id,NEW.payload_hash,NEW.correlation_id,NEW.requested_at,NEW.deadline_at)
 IS DISTINCT FROM
    (OLD.attempt_id,OLD.request_key,OLD.document_type,OLD.source_type,OLD.source_reference,
     OLD.mode,OLD.payload_artifact_id,OLD.payload_hash,OLD.correlation_id,OLD.requested_at,OLD.deadline_at) THEN
   RAISE EXCEPTION 'Document request inputs are immutable' USING ERRCODE='23514';
 END IF;
 IF OLD.status IN ('ready','failed','timed_out') AND NEW IS DISTINCT FROM OLD THEN
   RAISE EXCEPTION 'Terminal document request is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER immutable_document_request_attempts BEFORE UPDATE ON intellidocqe.document_request_attempts
  FOR EACH ROW EXECUTE FUNCTION intellidocqe.reject_immutable_update();
--> statement-breakpoint
CREATE TRIGGER immutable_evidence_links BEFORE UPDATE ON intellidocqe.evidence_links
  FOR EACH ROW EXECUTE FUNCTION intellidocqe.reject_immutable_update();
--> statement-breakpoint
CREATE UNIQUE INDEX evidence_links_attempt_unique ON intellidocqe.evidence_links(attempt_id, artifact_id, kind) WHERE attempt_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX evidence_links_request_unique ON intellidocqe.evidence_links(document_request_id, artifact_id, kind) WHERE document_request_id IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX evidence_links_comparison_unique ON intellidocqe.evidence_links(comparison_run_id, artifact_id, kind) WHERE comparison_run_id IS NOT NULL;

CREATE TABLE intellidocqe.document_requests (
 id uuid PRIMARY KEY, attempt_id uuid NOT NULL REFERENCES intellidocqe.scenario_attempts(id), request_key text NOT NULL,
 document_type text NOT NULL, source_type text NOT NULL DEFAULT 'local', source_reference text NOT NULL,
 mode text NOT NULL DEFAULT 'fetch-only' CHECK(mode IN ('fetch-only','trigger-and-fetch')),
 payload_artifact_id uuid REFERENCES intellidocqe.artifacts(id), correlation_id text,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','submitted','ready','failed','timed_out')),
 requested_at timestamptz NOT NULL DEFAULT now(), deadline_at timestamptz NOT NULL, UNIQUE(attempt_id,request_key),
 CHECK(deadline_at>requested_at)
);
--> statement-breakpoint
CREATE TABLE intellidocqe.document_request_attempts (
 id uuid PRIMARY KEY, document_request_id uuid NOT NULL REFERENCES intellidocqe.document_requests(id), attempt_number integer NOT NULL CHECK(attempt_number>0),
 operation text NOT NULL CHECK(operation IN ('submit','poll','retrieve')), status text NOT NULL CHECK(status IN ('success','pending','error')),
 error_code text, occurred_at timestamptz NOT NULL DEFAULT now(), UNIQUE(document_request_id,attempt_number)
);
--> statement-breakpoint
ALTER TABLE intellidocqe.comparison_runs ADD COLUMN document_request_id uuid REFERENCES intellidocqe.document_requests(id), ADD COLUMN scenario_attempt_id uuid REFERENCES intellidocqe.scenario_attempts(id);
--> statement-breakpoint
CREATE INDEX comparison_runs_document_request_idx ON intellidocqe.comparison_runs(document_request_id) WHERE document_request_id IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION intellidocqe.validate_comparison_links() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.document_request_id IS NOT NULL AND (NEW.scenario_attempt_id IS NULL OR NOT EXISTS(
 SELECT 1 FROM intellidocqe.document_requests WHERE id=NEW.document_request_id AND attempt_id=NEW.scenario_attempt_id
 )) THEN RAISE EXCEPTION 'Comparison request and scenario attempt mismatch' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND (NEW.document_request_id,NEW.scenario_attempt_id) IS DISTINCT FROM (OLD.document_request_id,OLD.scenario_attempt_id) THEN
 RAISE EXCEPTION 'Comparison links are immutable' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER comparison_link_validate BEFORE INSERT OR UPDATE ON intellidocqe.comparison_runs FOR EACH ROW EXECUTE FUNCTION intellidocqe.validate_comparison_links();
--> statement-breakpoint
CREATE FUNCTION intellidocqe.protect_document_request_inputs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.attempt_id,NEW.request_key,NEW.document_type,NEW.source_type,NEW.source_reference,
     NEW.mode,NEW.payload_artifact_id,NEW.correlation_id,NEW.requested_at,NEW.deadline_at)
 IS DISTINCT FROM
    (OLD.attempt_id,OLD.request_key,OLD.document_type,OLD.source_type,OLD.source_reference,
     OLD.mode,OLD.payload_artifact_id,OLD.correlation_id,OLD.requested_at,OLD.deadline_at) THEN
   RAISE EXCEPTION 'Document request inputs are immutable' USING ERRCODE='23514';
 END IF;
 IF OLD.status IN ('ready','failed','timed_out') AND NEW IS DISTINCT FROM OLD THEN
   RAISE EXCEPTION 'Terminal document request is immutable' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER immutable_document_request_inputs BEFORE UPDATE ON intellidocqe.document_requests FOR EACH ROW EXECUTE FUNCTION intellidocqe.protect_document_request_inputs();

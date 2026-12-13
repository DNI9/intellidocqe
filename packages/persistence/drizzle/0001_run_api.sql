ALTER TABLE intellidocqe.comparison_runs
  ADD COLUMN source_type text NOT NULL DEFAULT 'local',
  ADD COLUMN idempotency_key text,
  ADD COLUMN request_hash text,
  ADD CONSTRAINT comparison_runs_source_type_check CHECK (source_type = 'local'),
  ADD CONSTRAINT comparison_runs_idempotency_pair_check CHECK ((idempotency_key IS NULL) = (request_hash IS NULL)),
  ADD CONSTRAINT comparison_runs_request_hash_check CHECK (request_hash IS NULL OR request_hash ~ '^[0-9a-f]{64}$');
--> statement-breakpoint
CREATE UNIQUE INDEX comparison_runs_idempotency_unique ON intellidocqe.comparison_runs (idempotency_key) WHERE idempotency_key IS NOT NULL;
--> statement-breakpoint
CREATE FUNCTION intellidocqe.protect_run_api_inputs() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (NEW.source_type, NEW.idempotency_key, NEW.request_hash)
     IS DISTINCT FROM (OLD.source_type, OLD.idempotency_key, OLD.request_hash) THEN
    RAISE EXCEPTION 'Cannot rewrite run API inputs' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER immutable_run_api_inputs BEFORE UPDATE ON intellidocqe.comparison_runs
  FOR EACH ROW EXECUTE FUNCTION intellidocqe.protect_run_api_inputs();

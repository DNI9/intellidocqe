CREATE TABLE intellidocqe.comparison_findings (
  id uuid PRIMARY KEY,
  comparison_run_id uuid NOT NULL REFERENCES intellidocqe.comparison_runs(id),
  sequence_no integer NOT NULL CHECK (sequence_no >= 0),
  page_no integer CHECK (page_no IS NULL OR page_no > 0),
  category text NOT NULL CHECK (btrim(category) <> ''),
  severity text NOT NULL CHECK (severity IN ('info', 'warning', 'error')),
  summary text NOT NULL CHECK (btrim(summary) <> ''),
  details jsonb CHECK (details IS NULL OR jsonb_typeof(details) = 'object'),
  UNIQUE (comparison_run_id, sequence_no)
);
--> statement-breakpoint
CREATE INDEX comparison_findings_run_page_idx
  ON intellidocqe.comparison_findings (comparison_run_id, page_no, sequence_no);
--> statement-breakpoint
CREATE TRIGGER immutable_comparison_findings BEFORE UPDATE ON intellidocqe.comparison_findings
  FOR EACH ROW EXECUTE FUNCTION intellidocqe.reject_immutable_update();

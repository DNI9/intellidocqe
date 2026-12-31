CREATE TABLE intellidocqe.evidence_links (
 id uuid PRIMARY KEY, artifact_id uuid NOT NULL REFERENCES intellidocqe.artifacts(id),
 attempt_id uuid REFERENCES intellidocqe.scenario_attempts(id), document_request_id uuid REFERENCES intellidocqe.document_requests(id),
 comparison_run_id uuid REFERENCES intellidocqe.comparison_runs(id), kind text NOT NULL CHECK(kind IN ('pdf','report','screenshot','log','payload','other')),
 created_at timestamptz NOT NULL DEFAULT now(),
 CONSTRAINT evidence_single_owner CHECK(num_nonnulls(attempt_id,document_request_id,comparison_run_id)=1)
);
--> statement-breakpoint
CREATE INDEX evidence_links_attempt_idx ON intellidocqe.evidence_links(attempt_id) WHERE attempt_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX evidence_links_request_idx ON intellidocqe.evidence_links(document_request_id) WHERE document_request_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX evidence_links_comparison_idx ON intellidocqe.evidence_links(comparison_run_id) WHERE comparison_run_id IS NOT NULL;

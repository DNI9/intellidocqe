ALTER TABLE intellidocqe.baselines
  ADD COLUMN project_id uuid REFERENCES intellidocqe.projects(id),
  ADD COLUMN document_type text CHECK (document_type IS NULL OR btrim(document_type) <> ''),
  ADD COLUMN archived_at timestamptz;
--> statement-breakpoint
CREATE INDEX baselines_project_created_idx
  ON intellidocqe.baselines (project_id, created_at DESC, id DESC)
  WHERE project_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX baselines_created_idx
  ON intellidocqe.baselines (created_at DESC, id DESC);

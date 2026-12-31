CREATE TABLE intellidocqe.projects (
 id uuid PRIMARY KEY, project_key text NOT NULL UNIQUE CHECK (project_key ~ '^[A-Za-z0-9_-]{2,64}$'),
 name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200), archived_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE intellidocqe.project_node_types (
 id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES intellidocqe.projects(id), type_key text NOT NULL CHECK (type_key ~ '^[A-Za-z0-9_-]{2,64}$'), label text NOT NULL,
 depth integer NOT NULL CHECK (depth BETWEEN 1 AND 12), UNIQUE(project_id,type_key), UNIQUE(project_id,depth), UNIQUE(id,project_id,depth)
);
--> statement-breakpoint
CREATE TABLE intellidocqe.project_nodes (
 id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES intellidocqe.projects(id), parent_id uuid,
 node_type_id uuid NOT NULL REFERENCES intellidocqe.project_node_types(id), node_key text NOT NULL CHECK (node_key ~ '^[A-Za-z0-9_-]{2,64}$'),
 name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200), archived_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(id,project_id), FOREIGN KEY(parent_id,project_id) REFERENCES intellidocqe.project_nodes(id,project_id),
 UNIQUE(project_id,parent_id,node_key)
);
--> statement-breakpoint
CREATE UNIQUE INDEX project_nodes_root_key_unique ON intellidocqe.project_nodes(project_id,node_key) WHERE parent_id IS NULL;
--> statement-breakpoint
CREATE FUNCTION intellidocqe.validate_project_node() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE node_depth integer; parent_depth integer; seen_cycle boolean;
BEGIN
 SELECT depth INTO node_depth FROM intellidocqe.project_node_types WHERE id=NEW.node_type_id AND project_id=NEW.project_id;
 IF node_depth IS NULL THEN RAISE EXCEPTION 'Node type must belong to project' USING ERRCODE='23514'; END IF;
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
CREATE TRIGGER project_node_validate BEFORE INSERT OR UPDATE ON intellidocqe.project_nodes FOR EACH ROW EXECUTE FUNCTION intellidocqe.validate_project_node();
--> statement-breakpoint
CREATE TABLE intellidocqe.test_cases (
 id uuid PRIMARY KEY, project_id uuid NOT NULL REFERENCES intellidocqe.projects(id), node_id uuid NOT NULL,
 case_key text NOT NULL CHECK (length(btrim(case_key)) BETWEEN 2 AND 128), name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
 archived_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(project_id,case_key), UNIQUE(id,project_id),
 FOREIGN KEY(node_id,project_id) REFERENCES intellidocqe.project_nodes(id,project_id)
);
--> statement-breakpoint
CREATE TABLE intellidocqe.automation_bindings (
 id uuid PRIMARY KEY, test_case_id uuid NOT NULL REFERENCES intellidocqe.test_cases(id), framework text NOT NULL,
 repository text NOT NULL, scenario_key text NOT NULL, tag text NOT NULL,
 UNIQUE(framework,repository,scenario_key), UNIQUE(framework,repository,tag)
);
--> statement-breakpoint
CREATE FUNCTION intellidocqe.protect_node_type() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.project_id, NEW.depth) IS DISTINCT FROM (OLD.project_id, OLD.depth) AND EXISTS (
  SELECT 1 FROM intellidocqe.project_nodes WHERE node_type_id=OLD.id
 ) THEN RAISE EXCEPTION 'Cannot change assigned hierarchy depth' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END; $$;
--> statement-breakpoint
CREATE TRIGGER node_type_protect BEFORE UPDATE ON intellidocqe.project_node_types FOR EACH ROW EXECUTE FUNCTION intellidocqe.protect_node_type();

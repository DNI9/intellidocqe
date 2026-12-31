export interface ProjectTreeNodeType {
  id: string;
  typeKey: string;
  label: string;
  depth: number;
}

export interface ProjectTreeNode {
  id: string;
  projectId: string;
  parentId: string | null;
  nodeKey: string;
  name: string;
  archivedAt: Date | null;
  nodeType: ProjectTreeNodeType;
  children: ProjectTreeNode[];
}

export interface ResolvedTag {
  bindingId: string;
  framework: string;
  repository: string;
  scenarioKey: string;
  tag: string;
  testCase: {
    id: string;
    projectId: string;
    nodeId: string;
    caseKey: string;
    name: string;
    archivedAt: Date | null;
  };
  project: {
    id: string;
    projectKey: string;
    name: string;
    archivedAt: Date | null;
  };
  nodePath: Array<{
    id: string;
    nodeKey: string;
    name: string;
    typeKey: string;
    depth: number;
  }>;
}

export interface CatalogStore {
  getProjectTree(
    projectId: string,
    options?: { includeArchived?: boolean },
  ): Promise<ProjectTreeNode[] | null>;
  resolveTag(input: {
    framework: string;
    repository: string;
    tag: string;
    includeArchived?: boolean;
  }): Promise<ResolvedTag | null>;
}

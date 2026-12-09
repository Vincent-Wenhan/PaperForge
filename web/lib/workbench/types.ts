export type WorkbenchTab = "preview" | "code" | "changes" | "tests" | "artifacts";

// Unified workbench-navigation target (doc §8.2). Carries the optional context
// needed to land the user in the right tab AND the right file/revision, so a
// file-path click opens the editor instead of merely switching the tab.
export type WorkbenchTarget =
  | { tab: "preview" }
  | { tab: "code"; filePath: string; line?: number }
  | { tab: "changes"; filePath?: string; revisionId?: string }
  | { tab: "tests"; artifactId?: string }
  | { tab: "artifacts"; artifactId?: string };

export type EditorSaveState = "saved" | "saving" | "error";

export interface EditorTab {
  path: string;
  content: string;
  dirty: boolean;
  saveState: EditorSaveState;
  workspaceId?: string;
  baseRevisionId?: string | null;
  reloadVersion?: number;
}

export interface TreeNode {
  path: string;
  type: "file" | "directory";
  size?: number;
  children?: TreeNode[];
}

export interface RevisionFile {
  path: string;
  status: "added" | "modified" | "deleted";
  additions: number;
  deletions: number;
  patch: string;
}

export interface Revision {
  id: string;
  revision_id?: string;
  source: string;
  summary?: string | null;
  created_at?: string;
  changed_files?: string[];
}

export interface RevisionDiff {
  revision_id: string;
  source: string;
  summary: string | null;
  files: RevisionFile[];
}

export type CheckStatus = "running" | "passed" | "failed" | "timeout" | "skipped";

export interface IncrementalCheckResult {
  revision_id: string | null;
  status: CheckStatus;
  checks: { id: string; label: string; status: string; detail: string }[];
  passed: boolean | null;
  exit_code: number | null;
  duration: number | null;
  stdout: string;
  stderr: string;
  started_at: string | null;
  completed_at: string | null;
  kind?: string;
}

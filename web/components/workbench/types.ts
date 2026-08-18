"use client";

export interface TreeNode {
  path: string;
  type: "file" | "directory";
  size?: number;
  children?: TreeNode[];
}

export type EditorSaveState = "saved" | "saving" | "error";

export interface EditorTab {
  path: string;
  content: string;
  dirty: boolean;
  saveState?: EditorSaveState;
  workspaceId?: string;
  baseRevisionId?: string | null;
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

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useAppStore } from "@/lib/store";
import { buildNestedTree } from "./tree";
import type { TreeNode } from "./types";

export function useWorkspace(appId?: string, runId?: string) {
  const sandboxId = useAppStore((s) => s.sandbox?.id);
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [treeError, setTreeError] = useState(false);
  const request = useRef(0);

  const refreshTree = useCallback(async () => {
    const id = ++request.current;
    try {
      const response = appId ? await api.listAppTree(appId, runId)
        : sandboxId ? await api.getFileTree(sandboxId) : { tree: [] };
      if (id === request.current) {
        setTree(buildNestedTree(response.tree));
        setTreeError(false);
      }
    } catch {
      if (id === request.current) setTreeError(true);
    }
  }, [appId, runId, sandboxId]);

  useEffect(() => {
    void refreshTree();
    return () => { request.current++; };
  }, [refreshTree]);
  return { tree, treeError, refreshTree };
}

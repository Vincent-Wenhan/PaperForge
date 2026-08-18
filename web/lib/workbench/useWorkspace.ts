"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useAppStore } from "@/lib/store";
import { useToast } from "@/lib/toast";
import { buildNestedTree } from "@/components/workbench/CodeEditor";
import type { TreeNode } from "@/components/workbench/types";

// Workspace identity + tree/read/refresh + current revision + restore invalidation.
export function useWorkspace(
  appArtifactId: string | undefined,
  runId: string | undefined,
  refreshSignal: number,
) {
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [currentRevisionId, setCurrentRevisionId] = useState<string | null>(null);
  const [treeError, setTreeError] = useState(false);
  const sandbox = useAppStore((s) => s.sandbox);
  const { toast } = useToast();
  const previousAppId = useRef<string | undefined>(appArtifactId);

  // Reset editor-adjacent identity when the workspace changes.
  useEffect(() => {
    if (previousAppId.current && previousAppId.current !== appArtifactId) {
      setTree([]);
      setCurrentRevisionId(null);
    }
    previousAppId.current = appArtifactId;
  }, [appArtifactId]);

  // Load the head revision id.
  useEffect(() => {
    if (!appArtifactId) {
      setCurrentRevisionId(null);
      return;
    }
    let active = true;
    api.listAppRevisions(appArtifactId, runId)
      .then((resp) => {
        if (active) setCurrentRevisionId((resp.revisions?.[0]?.id as string) ?? null);
      })
      .catch(() => {
        if (active) setCurrentRevisionId(null);
      });
    return () => {
      active = false;
    };
  }, [appArtifactId, runId, refreshSignal]);

  // Load the tree.
  useEffect(() => {
    let active = true;
    if (appArtifactId) {
      api.listAppTree(appArtifactId, runId)
        .then((resp) => {
          if (active) {
            setTree(buildNestedTree(resp.tree || []));
            setTreeError(false);
          }
        })
        .catch(() => {
          if (active) {
            setTree([]);
            setTreeError(true);
          }
        });
      return () => {
        active = false;
      };
    }
    if (!sandbox) {
      setTree([]);
      setTreeError(false);
      return;
    }
    api.getFileTree(sandbox.id)
      .then((resp) => {
        if (active) {
          setTree(buildNestedTree(resp.tree || []));
          setTreeError(false);
        }
      })
      .catch(() => {
        if (active) {
          setTree([]);
          setTreeError(true);
        }
      });
    return () => {
      active = false;
    };
  }, [appArtifactId, runId, sandbox?.id, refreshSignal]);

  const refreshTree = useCallback(async () => {
    if (appArtifactId) {
      try {
        const resp = await api.listAppTree(appArtifactId, runId);
        setTree(buildNestedTree(resp.tree || []));
        setTreeError(false);
      } catch {
        setTreeError(true);
      }
      return;
    }
    if (!sandbox?.id) return;
    try {
      const resp = await api.getFileTree(sandbox.id);
      setTree(buildNestedTree(resp.tree || []));
      setTreeError(false);
    } catch {
      setTreeError(true);
    }
  }, [appArtifactId, runId, sandbox?.id]);

  return { tree, currentRevisionId, setCurrentRevisionId, refreshTree, treeError };
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "@/lib/api";
import { useToast } from "@/lib/toast";
import type { Sandbox } from "@/lib/store";
import type { EditorTab } from "./types";

export interface ConflictState {
  path: string;
  currentRevisionId: string | null;
  baseRevisionId: string | null;
}

export type SaveResult =
  | { ok: true; revisionId: string }
  | { ok: false; reason: "conflict" | "error" };

// Editor tabs + dirty/save/base-revision/conflict state. Isolation boundary
// for §8.1 optimistic-concurrency rules: every save carries the tab's base
// revision, a 409 surfaces as an explicit ConflictState (never an auto-force),
// and reload re-reads server content + resets baseRevisionId + clears dirty.
export function useEditorTabs(
  appArtifactId: string | undefined,
  runId: string | undefined,
  sandbox: Sandbox | null,
  headRevisionId: string | null,
) {
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [revealLine, setRevealLine] = useState<number | null>(null);
  const { toast } = useToast();

  // Track each open tab's base revision; survives tab content updates so a
  // save can always carry the precondition it was loaded against.
  const baseRevisionByPath = useRef<Map<string, string | null>>(new Map());
  const previousAppId = useRef<string | undefined>(appArtifactId);

  // Discard editor state when the workspace identity changes so stale tab
  // content can never be saved into a different workspace revision.
  useEffect(() => {
    if (previousAppId.current && previousAppId.current !== appArtifactId) {
      setTabs([]);
      setActiveTabPath(null);
      setConflict(null);
      baseRevisionByPath.current.clear();
    }
    previousAppId.current = appArtifactId;
  }, [appArtifactId]);

  const closeTab = useCallback(
    (path: string) => {
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.path === path);
        const filtered = prev.filter((t) => t.path !== path);
        if (activeTabPath === path) {
          const newIdx = Math.min(idx, filtered.length - 1);
          setActiveTabPath(filtered[newIdx]?.path ?? null);
        }
        return filtered;
      });
      baseRevisionByPath.current.delete(path);
      setConflict((c) => (c?.path === path ? null : c));
    },
    [activeTabPath],
  );

  const updateTabContent = useCallback((path: string, content: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.path === path ? { ...t, content, dirty: true, saveState: "saved" } : t)),
    );
  }, []);

  const openFile = useCallback(
    async (path: string) => {
      if (!sandbox && !appArtifactId) return;
      const existing = tabs.find((t) => t.path === path);
      if (existing) {
        setActiveTabPath(path);
        return;
      }
      try {
        let content: string;
        let baseRevisionId: string | null = null;
        if (appArtifactId) {
          const resp = await api.readAppFile(appArtifactId, path, runId);
          content = resp.content;
          baseRevisionId = resp.current_revision_id ?? null;
        } else {
          const resp = await api.readFile(sandbox!.id, path);
          content = resp.content;
        }
        const newTab: EditorTab = {
          path,
          content,
          dirty: false,
          saveState: "saved",
          workspaceId: appArtifactId ?? undefined,
          baseRevisionId,
        };
        baseRevisionByPath.current.set(path, baseRevisionId);
        setTabs((prev) => [...prev, newTab]);
        setActiveTabPath(path);
        setConflict((c) => (c?.path === path ? null : c));
      } catch (err) {
        toast({ title: "Open file failed", description: err instanceof Error ? err.message : String(err), variant: "error" });
      }
    },
    [sandbox, appArtifactId, runId, tabs, toast],
  );

  // Explicitly reload a file's server content — used by the conflict dialog's
  // "reload" action and by tab re-selection after a restore.
  const reloadFile = useCallback(
    async (path: string) => {
      if (!appArtifactId) return;
      try {
        const resp = await api.readAppFile(appArtifactId, path, runId);
        const baseRevisionId = resp.current_revision_id ?? null;
        baseRevisionByPath.current.set(path, baseRevisionId);
        setTabs((prev) =>
          prev.map((t) =>
            t.path === path
              ? { ...t, content: resp.content, dirty: false, saveState: "saved", baseRevisionId }
              : t,
          ),
        );
        setConflict((c) => (c?.path === path ? null : c));
      } catch (err) {
        toast({ title: "Reload failed", description: err instanceof Error ? err.message : String(err), variant: "error" });
      }
    },
    [appArtifactId, runId, toast],
  );

  const saveFile = useCallback(
    async (path: string): Promise<SaveResult> => {
      if (!sandbox && !appArtifactId) return { ok: false, reason: "error" };
      const tab = tabs.find((t) => t.path === path);
      if (!tab) return { ok: false, reason: "error" };
      if (tab.workspaceId && tab.workspaceId !== appArtifactId) {
        toast({
          title: "Workspace changed",
          description: "This tab belongs to an older workspace revision. Re-open the file to edit the current one.",
          variant: "error",
        });
        return { ok: false, reason: "error" };
      }
      const baseRevisionId = baseRevisionByPath.current.get(path) ?? null;
      setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, saveState: "saving" } : t)));
      try {
        let nextRev: string | null = null;
        if (appArtifactId) {
          const resp = await api.writeAppFile(appArtifactId, path, tab.content, runId, baseRevisionId, false);
          nextRev = resp.revision_id ?? null;
          baseRevisionByPath.current.set(path, nextRev);
          setTabs((prev) =>
            prev.map((t) =>
              t.path === path ? { ...t, dirty: false, saveState: "saved", baseRevisionId: nextRev } : t,
            ),
          );
        } else {
          await api.writeFile(sandbox!.id, path, tab.content);
          setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, dirty: false, saveState: "saved" } : t)));
        }
        return nextRev ? { ok: true, revisionId: nextRev } : { ok: true, revisionId: nextRev ?? "" };
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && err.code === "workspace_revision_conflict") {
          const detail = (err.payload as { detail?: { current_revision_id?: string | null } } | undefined)?.detail;
          const currentRev = detail?.current_revision_id ?? null;
          // Preserve the local buffer + dirty flag; surface an explicit
          // conflict so the dialog (never auto-force) drives resolution.
          setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, saveState: "error" } : t)));
          setConflict({ path, currentRevisionId: currentRev, baseRevisionId });
          return { ok: false, reason: "conflict" };
        } else {
          setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, saveState: "error" } : t)));
          toast({ title: "Save failed", description: err instanceof Error ? err.message : String(err), variant: "error" });
          return { ok: false, reason: "error" };
        }
      }
    },
    [sandbox, appArtifactId, runId, tabs, toast],
  );

  // "使用我的版本" — only reachable via the conflict dialog's explicit button.
  const saveFileForced = useCallback(
    async (path: string): Promise<SaveResult> => {
      if (!appArtifactId) return { ok: false, reason: "error" };
      const tab = tabs.find((t) => t.path === path);
      if (!tab) return { ok: false, reason: "error" };
      setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, saveState: "saving" } : t)));
      try {
        const resp = await api.writeAppFile(appArtifactId, path, tab.content, runId, null, true);
        const nextRev = resp.revision_id ?? null;
        baseRevisionByPath.current.set(path, nextRev);
        setTabs((prev) =>
          prev.map((t) =>
            t.path === path ? { ...t, dirty: false, saveState: "saved", baseRevisionId: nextRev } : t,
          ),
        );
        setConflict((c) => (c?.path === path ? null : c));
        return { ok: true, revisionId: nextRev ?? "" };
      } catch (err) {
        setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, saveState: "error" } : t)));
        toast({ title: "Save failed", description: err instanceof Error ? err.message : String(err), variant: "error" });
        return { ok: false, reason: "error" };
      }
    },
    [appArtifactId, runId, tabs, toast],
  );

  // Refresh every open tab's live content from the server after a restore.
  // Tabs whose files no longer exist are dropped (deleted files not shown).
  const reloadAllTabs = useCallback(async () => {
    if (!appArtifactId) return;
    const results = await Promise.all(
      tabs.map(async (t) => {
        try {
          const resp = await api.readAppFile(appArtifactId, t.path, runId);
          return { path: t.path, content: resp.content, baseRevisionId: resp.current_revision_id ?? null } as const;
        } catch {
          return { path: t.path, content: null, baseRevisionId: null } as const;
        }
      }),
    );
    const kept = new Map(
      results.filter((x) => x.content !== null).map((x) => [x.path, x.content as string]),
    );
    setTabs((prev) =>
      prev
        .filter((t) => kept.has(t.path))
        .map((t) => {
          const r = results.find((x) => x.path === t.path);
          baseRevisionByPath.current.set(t.path, r?.baseRevisionId ?? null);
          return {
            ...t,
            content: kept.get(t.path)!,
            dirty: false,
            saveState: "saved" as const,
            baseRevisionId: r?.baseRevisionId ?? null,
          };
        }),
    );
    // If the active tab was dropped (its file no longer exists), repoint to the
    // first surviving tab so the editor doesn't dangle on a deleted file.
    setActiveTabPath((cur) => {
      if (cur && kept.has(cur)) return cur;
      return kept.keys().next().value ?? null;
    });
  }, [appArtifactId, runId, tabs]);

  // Expose the base revision for a path (used to carry code.line navigation).
  const getBaseRevision = useCallback(
    (path: string) => baseRevisionByPath.current.get(path) ?? null,
    [],
  );

  const openFileAtLine = useCallback(
    async (path: string, line?: number) => {
      await openFile(path);
      if (line != null) setRevealLine(line);
    },
    [openFile],
  );

  return {
    tabs,
    activeTabPath,
    setActiveTabPath,
    conflict,
    setConflict,
    revealLine,
    openFile,
    openFileAtLine,
    reloadFile,
    closeTab,
    updateTabContent,
    saveFile,
    saveFileForced,
    reloadAllTabs,
    getBaseRevision,
  };
}

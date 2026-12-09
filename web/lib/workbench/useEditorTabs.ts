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
) {
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictState | null>(null);
  const [reveal, setReveal] = useState<{ path: string; line: number } | null>(null);
  const { toast } = useToast();

  const saves = useRef(new Set<string>());
  const openIntent = useRef(0);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const closeTab = useCallback((path: string) => {
    if (saves.current.has(path)) return;
    setTabs((prev) => prev.filter((t) => t.path !== path));
    setActiveTabPath((active) => active === path ? tabs.find((t) => t.path !== path)?.path ?? null : active);
    setConflict((c) => c?.path === path ? null : c);
  }, [tabs]);

  const updateTabContent = useCallback((path: string, content: string) => {
    setTabs((prev) => prev.map((t) => t.path === path && t.content !== content
      ? { ...t, content, dirty: true } : t));
  }, []);

  const readTab = useCallback(async (path: string): Promise<EditorTab> => {
    if (appArtifactId) {
      const file = await api.readAppFile(appArtifactId, path, runId);
      return { path, content: file.content, baseRevisionId: file.current_revision_id ?? null, dirty: false, saveState: "saved" };
    }
    if (!sandbox) throw new Error("Workspace unavailable");
    const file = await api.readFile(sandbox.id, path);
    return { path, content: file.content, dirty: false, saveState: "saved" };
  }, [appArtifactId, runId, sandbox]);

  const openFile = useCallback(async (path: string) => {
    const intent = ++openIntent.current;
    if (tabs.some((t) => t.path === path)) {
      setActiveTabPath(path);
      return;
    }
    try {
      const next = await readTab(path);
      if (!mounted.current) return;
      setTabs((prev) => prev.some((t) => t.path === path) ? prev : [...prev, next]);
      if (openIntent.current === intent) setActiveTabPath(path);
    } catch (error) {
      if (mounted.current) toast({ title: "Open file failed", description: String(error), variant: "error" });
    }
  }, [tabs, readTab, toast]);

  const reloadFile = useCallback(async (path: string) => {
    const original = tabs.find((t) => t.path === path);
    try {
      const next = await readTab(path);
      setTabs((prev) => prev.map((t) => t === original ? { ...next, reloadVersion: (t.reloadVersion ?? 0) + 1 } : t));
      setConflict((c) => c?.path === path ? null : c);
    } catch (error) {
      if (mounted.current) toast({ title: "Reload failed", description: String(error), variant: "error" });
    }
  }, [tabs, readTab, toast]);

  const saveFile = useCallback(async (path: string, force = false): Promise<SaveResult> => {
    const tab = tabs.find((t) => t.path === path);
    if (!tab || saves.current.has(path) || (!appArtifactId && !sandbox)) return { ok: false, reason: "error" };
    saves.current.add(path);
    const base = tab.baseRevisionId ?? null;
    setTabs((prev) => prev.map((t) => t.path === path ? { ...t, saveState: "saving" } : t));
    try {
      let revisionId = "";
      if (appArtifactId) {
        const response = await api.writeAppFile(appArtifactId, path, tab.content, runId, force ? null : base, force);
        revisionId = response.revision_id ?? "";
      } else {
        await api.writeFile(sandbox!.id, path, tab.content);
      }
      if (!mounted.current) return { ok: false, reason: "error" };
      setTabs((prev) => prev.map((t) => t.path === path
        ? { ...t, dirty: t.content !== tab.content, saveState: "saved", baseRevisionId: revisionId || null } : t));
      setConflict((c) => c?.path === path ? null : c);
      return { ok: true, revisionId };
    } catch (err) {
      if (!mounted.current) return { ok: false, reason: "error" };
      setTabs((prev) => prev.map((t) => t.path === path ? { ...t, saveState: "error" } : t));
      if (err instanceof ApiError && err.status === 409 && err.code === "workspace_revision_conflict") {
        const payload = err.payload as { detail?: { current_revision_id?: string } } | undefined;
        setConflict({ path, currentRevisionId: payload?.detail?.current_revision_id ?? null, baseRevisionId: base });
        return { ok: false, reason: "conflict" };
      }
      toast({ title: "Save failed", description: String(err), variant: "error" });
      return { ok: false, reason: "error" };
    } finally {
      saves.current.delete(path);
    }
  }, [tabs, appArtifactId, runId, sandbox, toast]);

  const reloadAllTabs = useCallback(async () => {
    const updates = new Map<EditorTab, EditorTab | null>();
    await Promise.all(tabs.map(async (tab) => {
      try {
        updates.set(tab, { ...await readTab(tab.path), reloadVersion: (tab.reloadVersion ?? 0) + 1 });
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) updates.set(tab, null);
        else if (mounted.current) toast({ title: "Could not refresh " + tab.path, description: String(error), variant: "error" });
      }
    }));
    setTabs((prev) => prev.flatMap((t) => updates.has(t) ? updates.get(t) ?? [] : t));
  }, [tabs, readTab, toast]);

  const openFileAtLine = useCallback(async (path: string, line?: number) => {
    setReveal(line == null ? null : { path, line });
    await openFile(path);
  }, [openFile]);

  return {
    tabs, activeTabPath: tabs.some((t) => t.path === activeTabPath) ? activeTabPath : tabs[0]?.path ?? null,
    conflict, setConflict, reveal, openFile, openFileAtLine, reloadFile,
    closeTab, updateTabContent, saveFile, reloadAllTabs,
  };
}

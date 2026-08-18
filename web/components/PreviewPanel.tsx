"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { api, ApiError } from "@/lib/api";
import { useAppStore } from "@/lib/store";
import { useToast } from "@/lib/toast";
import { ConsoleLogs } from "./ConsoleLogs";
import { CodeEditor, buildNestedTree } from "./workbench/CodeEditor";
import { PreviewFrame } from "./workbench/PreviewFrame";
import { ChangesList } from "./workbench/ChangesList";
import { TestsTab } from "./workbench/TestsTab";
import { ArtifactsList } from "./workbench/ArtifactsList";
import type { EditorTab, TreeNode } from "./workbench/types";

type Tab = "preview" | "code" | "changes" | "tests" | "artifacts" | "logs";

const WORKBENCH_TABS: { id: Tab; label: string }[] = [
  { id: "preview", label: "Preview" },
  { id: "code", label: "Code" },
  { id: "changes", label: "Changes" },
  { id: "tests", label: "Tests" },
  { id: "artifacts", label: "Artifacts" },
  { id: "logs", label: "Logs" },
];

const SANDBOX_STATUS_LABEL: Record<string, string> = {
  running: "Running",
  pending: "Starting",
  stopped: "Stopped",
  error: "Error",
};

// ponytail: tracked on the component, not a module-level singleton, so a
// remount starts a clean countdown and no cross-test state leaks.
export function PreviewPanel() {
  const currentRun = useAppStore((s) => s.currentRun);
  const sandbox = useAppStore((s) => s.sandbox);
  const preview = useAppStore((s) => s.preview);
  const artifacts = useAppStore((s) => s.artifacts);
  const events = useAppStore((s) => s.events);
  const appArtifactId = artifacts.find((artifact) => artifact.type === "nextjs_app")?.id;
  const workbenchRequest = useAppStore((s) => s.workbenchRequest);
  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<Tab>("preview");
  const [tree, setTree] = useState<TreeNode[]>([]);
  const [tabs, setTabs] = useState<EditorTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const [revisionId, setRevisionId] = useState<string | null>(null);
  const [lastSavedRevisionId, setLastSavedRevisionId] = useState<string | null>(null);
  const previousAppId = useRef<string | undefined>(appArtifactId);
  const checkTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Track each open tab's base revision so saves can carry a precondition.
  const baseRevisionByPath = useRef<Map<string, string | null>>(new Map());

  // Discard editor state when the workspace identity changes so stale tab
  // content can never be saved into a different workspace revision.
  useEffect(() => {
    if (previousAppId.current && previousAppId.current !== appArtifactId) {
      setTabs([]);
      setActiveTabPath(null);
      setRevisionId(null);
      baseRevisionByPath.current.clear();
    }
    previousAppId.current = appArtifactId;
  }, [appArtifactId]);

  // Load the current head revision id for the app artifact.
  useEffect(() => {
    if (!appArtifactId) return;
    let active = true;
    api.listAppRevisions(appArtifactId, currentRun?.id)
      .then((resp) => {
        if (active) setRevisionId((resp.revisions?.[0]?.id as string) ?? null);
      })
      .catch(() => {
        if (active) setRevisionId(null);
      });
    return () => {
      active = false;
    };
  }, [appArtifactId, currentRun?.id, lastSavedRevisionId]);

  const openFile = useCallback(
    async (path: string) => {
      if (!sandbox && !appArtifactId) return;
      const existing = tabs.find((t) => t.path === path);
      if (existing) {
        setActiveTabPath(path);
        return;
      }
      try {
        const resp = appArtifactId
          ? await api.readAppFile(appArtifactId, path, currentRun?.id)
          : await api.readFile(sandbox!.id, path);
        const newTab: EditorTab = {
          path,
          content: resp.content,
          dirty: false,
          saveState: "saved",
          workspaceId: appArtifactId ?? undefined,
        };
        baseRevisionByPath.current.set(path, revisionId);
        setTabs((prev) => [...prev, newTab]);
        setActiveTabPath(path);
      } catch (err) {
        toast({ title: "Open file failed", description: err instanceof Error ? err.message : String(err), variant: "error" });
      }
    },
    [sandbox, appArtifactId, currentRun?.id, tabs, revisionId, toast],
  );

  // External navigation (workbenchRequest) — switch to the target tab and, for
  // file targets, open the file in the editor.
  useEffect(() => {
    if (!workbenchRequest) return;
    const target = workbenchRequest.target;
    const map: Record<string, Tab> = { preview: "preview", code: "code", changes: "changes", tests: "tests", artifacts: "artifacts" };
    const tab = map[target.tab] ?? "preview";
    setActiveTab(tab);
    if (target.tab === "code" && target.filePath && openFile) {
      void openFile(target.filePath);
    }
  }, [workbenchRequest, openFile]);

  // Load the file tree via app artifact or running sandbox.
  useEffect(() => {
    let active = true;
    if (appArtifactId) {
      api.listAppTree(appArtifactId, currentRun?.id)
        .then((resp) => {
          if (active) setTree(buildNestedTree(resp.tree || []));
        })
        .catch(() => {
          if (active) {
            setTree([]);
            toast({ title: "Workspace unavailable", description: "Could not load the app file tree.", variant: "error" });
          }
        });
      return () => {
        active = false;
      };
    }
    if (!sandbox) {
      setTree([]);
      return;
    }
    api.getFileTree(sandbox.id)
      .then((resp) => {
        if (!active) return;
        setTree(buildNestedTree(resp.tree || []));
      })
      .catch(() => {
        if (active) {
          setTree([]);
          toast({ title: "Workspace unavailable", description: "Could not load the sandbox file tree.", variant: "error" });
        }
      });
    return () => {
      active = false;
    };
  }, [appArtifactId, currentRun?.id, sandbox?.id, toast]);

  const refreshTree = useCallback(async () => {
    if (appArtifactId) {
      try {
        const resp = await api.listAppTree(appArtifactId, currentRun?.id);
        setTree(buildNestedTree(resp.tree || []));
      } catch (err) {
        toast({ title: "Refresh failed", description: err instanceof Error ? err.message : String(err), variant: "error" });
      }
      return;
    }
    if (!sandbox?.id) return;
    try {
      const resp = await api.getFileTree(sandbox.id);
      setTree(buildNestedTree(resp.tree || []));
    } catch (err) {
      toast({ title: "Refresh failed", description: err instanceof Error ? err.message : String(err), variant: "error" });
    }
  }, [appArtifactId, currentRun?.id, sandbox?.id, toast]);

  const scheduleIncrementalCheck = useCallback(() => {
    if (!appArtifactId) return;
    if (checkTimer.current) clearTimeout(checkTimer.current);
    // ponytail: 500ms debounce is the one allowed setTimeout per the spec —
    // it coalesces rapid keystroke-saves into a single typecheck.
    checkTimer.current = setTimeout(() => {
      void api.runAppChecks(appArtifactId, currentRun?.id).catch(() => {
        /* incremental check is best-effort */
      });
    }, 500);
  }, [appArtifactId, currentRun?.id]);

  useEffect(() => () => {
    if (checkTimer.current) clearTimeout(checkTimer.current);
  }, []);

  const saveFile = useCallback(
    async (path: string) => {
      if (!sandbox && !appArtifactId) return;
      const tab = tabs.find((t) => t.path === path);
      if (!tab) return;
      if (tab.workspaceId && tab.workspaceId !== appArtifactId) {
        toast({
          title: "Workspace changed",
          description: "This tab belongs to an older workspace revision. Re-open the file to edit the current one.",
          variant: "error",
        });
        return;
      }
      const baseRevisionId = baseRevisionByPath.current.get(path) ?? undefined;
      setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, saveState: "saving" } : t)));
      try {
        if (appArtifactId) {
          const resp = await api.writeAppFile(appArtifactId, path, tab.content, currentRun?.id, baseRevisionId);
          const nextRev = resp.revision_id ?? null;
          baseRevisionByPath.current.set(path, nextRev);
          setLastSavedRevisionId(nextRev);
          setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, dirty: false, saveState: "saved" } : t)));
          scheduleIncrementalCheck();
        } else {
          await api.writeFile(sandbox!.id, path, tab.content);
          setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, dirty: false, saveState: "saved" } : t)));
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 409 && err.code === "workspace_revision_conflict") {
          const currentRev = (err.payload as { current_revision_id?: string } | undefined)?.current_revision_id;
          setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, saveState: "error" } : t)));
          toast({
            title: "File was updated by the agent",
            description: currentRev
              ? "Reload the file to see the agent's latest version before editing."
              : "The workspace changed. Reload the file to continue.",
            variant: "error",
          });
        } else {
          setTabs((prev) => prev.map((t) => (t.path === path ? { ...t, saveState: "error" } : t)));
          toast({ title: "Save failed", description: err instanceof Error ? err.message : String(err), variant: "error" });
        }
      }
    },
    [sandbox, appArtifactId, currentRun?.id, tabs, toast, scheduleIncrementalCheck],
  );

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
    },
    [activeTabPath],
  );

  const updateTabContent = useCallback((path: string, content: string) => {
    setTabs((prev) =>
      prev.map((t) => (t.path === path ? { ...t, content, dirty: true, saveState: "saved" } : t)),
    );
  }, []);

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden">
      <div className="flex items-center justify-between border-b border-border bg-muted/30">
        <div className="flex" role="tablist">
          {WORKBENCH_TABS.map((tab) => {
            const count =
              tab.id === "artifacts"
                ? artifacts.length
                : tab.id === "logs"
                  ? events.length
                  : undefined;
            return (
              <button
                key={tab.id}
                role="tab"
                aria-selected={activeTab === tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-2 text-xs border-b-2 transition-colors ${
                  activeTab === tab.id
                    ? "border-primary font-medium bg-background"
                    : "border-transparent text-muted-foreground hover:text-foreground hover:bg-muted/50"
                }`}
              >
                {tab.label}
                {count !== undefined && count > 0 && (
                  <span className="ml-1 text-muted-foreground">{count}</span>
                )}
              </button>
            );
          })}
        </div>
        <div className="pr-2 text-xs text-muted-foreground">
          {sandbox
            ? `Sandbox: ${SANDBOX_STATUS_LABEL[sandbox.status] || sandbox.status}`
            : appArtifactId
              ? "App workspace ready"
              : "No sandbox"}
        </div>
      </div>

      <div className="flex-1 overflow-hidden">
        {activeTab === "preview" && <PreviewFrame sandbox={sandbox} preview={preview} />}
        {activeTab === "code" && (
          <CodeEditor
            tree={tree}
            tabs={tabs}
            activeTabPath={activeTabPath}
            sandbox={sandbox}
            onOpenFile={openFile}
            onCloseTab={closeTab}
            onSaveFile={saveFile}
            onContentChange={updateTabContent}
            onRefreshTree={refreshTree}
          />
        )}
        {activeTab === "changes" && (
          <ChangesList appArtifactId={appArtifactId} runId={currentRun?.id} events={events} />
        )}
        {activeTab === "tests" && (
          <TestsTab artifacts={artifacts} sandbox={sandbox} preview={preview} />
        )}
        {activeTab === "artifacts" && <ArtifactsList artifacts={artifacts} />}
        {activeTab === "logs" && <ConsoleLogs sandboxId={sandbox?.id} />}
      </div>
    </div>
  );
}

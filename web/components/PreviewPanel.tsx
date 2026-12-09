"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "@/lib/api";
import { useAppStore } from "@/lib/store";
import { useToast } from "@/lib/toast";
import { ConsoleLogs } from "./ConsoleLogs";
import { CodeEditor } from "./workbench/CodeEditor";
import { PreviewFrame } from "./workbench/PreviewFrame";
import { ChangesList } from "./workbench/ChangesList";
import { TestsTab } from "./workbench/TestsTab";
import { ArtifactsList } from "./workbench/ArtifactsList";
import { ConflictDialog } from "./workbench/ConflictDialog";
import { useWorkspace } from "@/lib/workbench/useWorkspace";
import { FileActions } from "./workbench/FileActions";
import { useEditorTabs } from "@/lib/workbench/useEditorTabs";
import { usePreview } from "@/lib/workbench/usePreview";
import type { WorkbenchTarget } from "@/lib/workbench/types";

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

const TAB_BY_TARGET: Record<WorkbenchTarget["tab"], Tab> = {
  preview: "preview",
  code: "code",
  changes: "changes",
  tests: "tests",
  artifacts: "artifacts",
};

export function PreviewPanel() {
  const currentRun = useAppStore((s) => s.currentRun);
  const sandbox = useAppStore((s) => s.sandbox);
  const appArtifactId = useAppStore((s) => s.artifacts.find((a) => a.type === "nextjs_app")?.id);
  return <WorkspacePanel key={JSON.stringify([currentRun?.id, appArtifactId ?? sandbox?.id])} appArtifactId={appArtifactId} />;
}

function WorkspacePanel({ appArtifactId }: { appArtifactId?: string }) {
  const currentRun = useAppStore((s) => s.currentRun);
  const sandbox = useAppStore((s) => s.sandbox);
  const preview = useAppStore((s) => s.preview);
  const artifacts = useAppStore((s) => s.artifacts);
  const events = useAppStore((s) => s.events);
  const workbenchRequest = useAppStore((s) => s.workbenchRequest);
  const openWorkbench = useAppStore((s) => s.openWorkbench);
  const { toast } = useToast();

  const [activeTab, setActiveTab] = useState<Tab>("preview");
  const [changesRevisionId, setChangesRevisionId] = useState<string | null>(null);
  const [changesFilePath, setChangesFilePath] = useState<string | null>(null);
  const [testsArtifactId, setTestsArtifactId] = useState<string | null>(null);
  const [artifactsArtifactId, setArtifactsArtifactId] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [changesRefreshToken, setChangesRefreshToken] = useState(0);

  const { tree, refreshTree, treeError } = useWorkspace(
    appArtifactId,
    currentRun?.id,
  );

  const {
    tabs,
    activeTabPath,
    conflict,
    setConflict,
    reveal,
    openFile,
    openFileAtLine,
    reloadFile,
    closeTab,
    updateTabContent,
    saveFile,
    reloadAllTabs,
  } = useEditorTabs(appArtifactId, currentRun?.id, sandbox);

  const { scheduleIncrementalCheck, refreshPreview, previewNonce } = usePreview(
    appArtifactId,
    currentRun?.id,
  );

  const targetSeqRef = useRef<number | null>(null);

  // Consume workbenchRequest: switch tab and carry context fields.
  useEffect(() => {
    if (!workbenchRequest) return;
    const { target, seq } = workbenchRequest;
    if (targetSeqRef.current === seq) return;
    targetSeqRef.current = seq;
    setActiveTab(TAB_BY_TARGET[target.tab]);
    if (target.tab === "code" && "filePath" in target && target.filePath) {
      const line = "line" in target ? target.line : undefined;
      void openFileAtLine(target.filePath, line);
    }
    if (target.tab === "changes") {
      if ("revisionId" in target && target.revisionId) setChangesRevisionId(target.revisionId);
      if ("filePath" in target && target.filePath) setChangesFilePath(target.filePath);
    }
    if (target.tab === "tests" && "artifactId" in target && target.artifactId) {
      setTestsArtifactId(target.artifactId);
    }
    if (target.tab === "artifacts" && "artifactId" in target && target.artifactId) {
      setArtifactsArtifactId(target.artifactId);
    }
  }, [workbenchRequest, openFileAtLine]);

  // Wire save → incremental check (the only path that triggers a typecheck).
  // The check is scheduled only on an explicit successful save result, and the
  // exact revision id the save produced is passed through — never inferred from
  // a stale `conflict` closure.
  const handleSave = useCallback(
    async (path: string) => {
      const result = await saveFile(path);
      if (result.ok) {
        scheduleIncrementalCheck(result.revisionId);
        setChangesRefreshToken((n) => n + 1);
      }
    },
    [saveFile, scheduleIncrementalCheck],
  );

  // Conflict dialog actions.
  const handleViewDiff = useCallback(() => {
    if (!conflict) return;
    openWorkbench({ tab: "changes", revisionId: conflict.currentRevisionId ?? undefined, filePath: conflict.path });
    setActiveTab("changes");
    setConflict(null);
  }, [conflict, openWorkbench, setConflict]);

  const handleForce = useCallback(async () => {
    if (!conflict) return;
    const result = await saveFile(conflict.path, true);
    if (result.ok) scheduleIncrementalCheck(result.revisionId);
  }, [conflict, saveFile, scheduleIncrementalCheck]);

  const handleReload = useCallback(async () => {
    if (!conflict) return;
    await reloadFile(conflict.path);
  }, [conflict, reloadFile]);

  // Restore a revision from the Changes list and sync every workbench view.
  const handleRestore = useCallback(
    async (revisionId: string, targetAppId: string) => {
      setRestoring(true);
      try {
        const resp = await api.restoreAppRevision(targetAppId, revisionId, currentRun?.id);
        toast({ title: "Checkpoint restored", variant: "success" });
        await refreshTree();
        await reloadAllTabs();
        setChangesRevisionId(resp.current_revision_id ?? null);
        refreshPreview();
      } catch (err) {
        toast({ title: "Restore failed", description: err instanceof Error ? err.message : String(err), variant: "error" });
        throw err;
      } finally {
        setRestoring(false);
      }
    },
    [currentRun?.id, refreshTree, reloadAllTabs, refreshPreview, toast],
  );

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
        {activeTab === "preview" && (
          <PreviewFrame sandbox={sandbox} preview={preview} refreshNonce={previewNonce} />
        )}
        {activeTab === "code" && (
          <CodeEditor
            tree={tree}
            tabs={tabs}
            activeTabPath={activeTabPath}
            actions={<FileActions appId={appArtifactId} sandboxId={sandbox?.id} runId={currentRun?.id}
              activePath={activeTabPath} tabs={tabs} onChanged={async (removed, next) => {
                if (removed) tabs.filter((t) => t.path === removed || t.path.startsWith(removed + "/")).forEach((t) => closeTab(t.path));
                await refreshTree();
                setChangesRefreshToken((n) => n + 1);
                if (next) await openFile(next);
              }} />}
            treeError={treeError}
            reveal={reveal}
            onOpenFile={openFile}
            onCloseTab={closeTab}
            onSaveFile={handleSave}
            onContentChange={updateTabContent}
            onRefreshTree={refreshTree}
          />
        )}
        {activeTab === "changes" && (
          <ChangesList
            appArtifactId={appArtifactId}
            runId={currentRun?.id}
            selectedRevisionId={changesRevisionId}
            selectedFilePath={changesFilePath}
            onRestore={handleRestore}
            restoring={restoring}
            refreshToken={changesRefreshToken}
            onSelectRevision={setChangesRevisionId}
          />
        )}
        {activeTab === "tests" && (
          <TestsTab
            artifacts={artifacts}
            sandbox={sandbox}
            preview={preview}
            selectedArtifactId={testsArtifactId}
          />
        )}
        {activeTab === "artifacts" && (
          <ArtifactsList artifacts={artifacts} selectedArtifactId={artifactsArtifactId} />
        )}
        {activeTab === "logs" && <ConsoleLogs sandboxId={sandbox?.id} />}
      </div>

      {conflict && (
        <ConflictDialog
          conflict={conflict}
          onViewDiff={handleViewDiff}
          onReload={handleReload}
          onForce={handleForce}
          onDismiss={() => setConflict(null)}
        />
      )}
    </div>
  );
}

"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { api } from "@/lib/api";
import { useAppStore } from "@/lib/store";
import { useIsMobile } from "@/lib/useMediaQuery";
import { useRunSession } from "@/lib/useRunSession";
import { Sidebar } from "@/components/Sidebar";
import { GlobalHeader } from "@/components/shell/GlobalHeader";
import { AppShell } from "@/components/shell/AppShell";
import { ConversationPane } from "@/components/shell/ConversationPane";
import { WorkbenchPane } from "@/components/shell/WorkbenchPane";
import { CommandPalette } from "@/components/dialogs/CommandPalette";
import { SkeletonMessage, SidebarSkeleton } from "@/components/Skeleton";

export default function RunWorkspacePage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const [runs, setRuns] = useState<any[]>([]);
  const [library, setLibrary] = useState<any[]>([]);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const session = useRunSession(params.id);
  const currentRun = useAppStore((s) => s.currentRun);
  const currentRunId = useAppStore((s) => s.currentRun?.id);
  const workbenchMode = useAppStore((s) => s.workbenchMode);
  const connection = useAppStore((s) => s.connection);
  const isRunning = useAppStore((s) => s.isRunning);
  const sidebarCollapsed = useAppStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useAppStore((s) => s.setSidebarCollapsed);
  const isMobile = useIsMobile();

  useEffect(() => {
    Promise.all([api.listRuns(), api.listLibrary()])
      .then(([runsResp, libResp]) => {
        setRuns(runsResp);
        setLibrary(libResp.papers || []);
      })
      .catch(console.error);
  }, []);

  const loading = session.loading;
  const error = session.error?.userMessage || null;

  useEffect(() => {
    if (!currentRun) return;
    setRuns((prev) => {
      const index = prev.findIndex((run) => run.id === currentRun.id);
      if (index < 0) return [currentRun, ...prev];
      const next = [...prev];
      next[index] = { ...next[index], ...currentRun };
      return next;
    });
  }, [currentRun]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, []);

  useEffect(() => {
    if (isRunning) setMobileSidebarOpen(false);
  }, [isRunning]);

  useEffect(() => {
    if (!mobileSidebarOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileSidebarOpen(false);
    };
    window.addEventListener("keydown", onKey);

    // Lock body scroll while the off-canvas sidebar is open.
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [mobileSidebarOpen]);

  const handleNewRun = async () => {
    const run = await api.createRun("New Run");
    setRuns((prev) => [run, ...prev]);
    router.push(`/runs/${run.id}`);
  };

  const handleSelectRun = (runId: string) => {
    router.push(`/runs/${runId}`);
    setMobileSidebarOpen(false);
  };

  const attachPaper = (paper: any) => {
    const store = useAppStore.getState();
    store.addAttachment({
      id: `paper-${paper.paper_id}`,
      type: "paper",
      name: paper.title,
      paperId: paper.paper_id,
    });
  };

  const selectRun = (runId: string) => {
    router.push(`/runs/${runId}`);
    setMobileSidebarOpen(false);
  };

  const toggleSidebar = () => {
    if (isMobile) {
      setMobileSidebarOpen((v) => !v);
    } else {
      setSidebarCollapsed(!sidebarCollapsed);
    }
  };

  const sidebar = (
    <Sidebar
      runs={runs}
      library={library}
      onNewRun={handleNewRun}
      onSelectRun={selectRun}
      currentRunId={currentRunId}
      collapsed={!isMobile && sidebarCollapsed}
      onToggleCollapse={toggleSidebar}
      onCloseMobile={() => setMobileSidebarOpen(false)}
      onOpenPaper={(paperId) => router.push(`/library/${paperId}`)}
      onAttachPaper={attachPaper}
      open={isMobile && mobileSidebarOpen}
    />
  );

  if (loading) {
    return (
      <>
        <div className="flex h-dvh min-h-0 flex-col overflow-hidden">
          <GlobalHeader
            onToggleCommandPalette={() => setPaletteOpen(true)}
            currentRun={currentRun}
            connectionStatus={session.error ? "error" : connection}
          />
          <div className="flex flex-1 min-h-0 overflow-hidden">
            <SidebarSkeleton />
            <div className="flex-1 p-4 space-y-4">
              <SkeletonMessage />
              <SkeletonMessage />
            </div>
          </div>
        </div>
        {error && (
          <div className="flex items-center justify-between gap-3 border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-xs" role="alert">
            <span className="text-destructive">{error}</span>
            <div className="flex gap-2">
              <button onClick={session.retry} className="underline">Retry</button>
              <button onClick={() => router.push("/")} className="underline">Back home</button>
            </div>
          </div>
        )}
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      </>
    );
  }

  return (
    <>
      <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-background text-foreground">
        <GlobalHeader
          onToggleCommandPalette={() => setPaletteOpen(true)}
          onToggleSidebar={toggleSidebar}
          sidebarExpanded={isMobile ? mobileSidebarOpen : !sidebarCollapsed}
          currentRun={currentRun}
          connectionStatus={session.error ? "error" : connection}
        />
        {error && (
          <div
            className="flex shrink-0 items-center justify-between gap-3 border-b border-destructive/30 bg-destructive/10 px-3 py-2 text-xs"
            role="alert"
          >
            <span className="text-destructive">{error}</span>
            <div className="flex gap-2">
              <button onClick={session.retry} className="underline">Retry</button>
              <button onClick={() => router.push("/")} className="underline">Back home</button>
            </div>
          </div>
        )}
        <AppShell
          sidebar={sidebar}
          conversation={<ConversationPane />}
          workbench={<WorkbenchPane />}
        />
      </div>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </>
  );
}

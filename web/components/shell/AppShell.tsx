"use client";

import type { ReactNode } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { useAppStore } from "@/lib/store";
import { useIsMobile, useIsTablet } from "@/lib/useMediaQuery";

interface AppShellProps {
  sidebar: ReactNode;
  conversation: ReactNode;
  workbench: ReactNode;
}

export function AppShell({ sidebar, conversation, workbench }: AppShellProps) {
  const workbenchMode = useAppStore((s) => s.workbenchMode);
  const setWorkbenchMode = useAppStore((s) => s.setWorkbenchMode);
  const isMobile = useIsMobile();
  const isTablet = useIsTablet();

  if (workbenchMode === "closed") {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
        {sidebar}
        <main className="flex min-w-0 flex-1 overflow-hidden">{conversation}</main>
      </div>
    );
  }

  // Mobile/tablet: no horizontal split — switch between chat and workbench.
  if (isMobile || isTablet) {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
        {sidebar}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <div className="flex shrink-0 items-center gap-2 border-b border-border px-2 py-1 text-xs">
            <button
              onClick={() => setWorkbenchMode("closed")}
              className="px-2 py-1 rounded hover:bg-accent"
              aria-label="Back to chat"
            >
              ← Back to chat
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-hidden">{workbench}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      {sidebar}
      <PanelGroup
        direction="horizontal"
        className="min-w-0 flex-1"
        autoSaveId="paperforge-workspace"
      >
        <Panel defaultSize={54} minSize={34} className="min-w-0">
          <div className="h-full min-h-0 overflow-hidden">{conversation}</div>
        </Panel>
        <PanelResizeHandle id="conversation-workbench" className="w-1 bg-border hover:bg-primary/40 transition-colors" />
        <Panel defaultSize={46} minSize={28} maxSize={66} className="min-w-0">
          <div className="h-full min-h-0 overflow-hidden">{workbench}</div>
        </Panel>
      </PanelGroup>
    </div>
  );
}

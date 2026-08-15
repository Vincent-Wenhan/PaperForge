"use client";

import type { ReactNode } from "react";
import { Panel, PanelGroup, PanelResizeHandle } from "react-resizable-panels";
import { useAppStore } from "@/lib/store";

interface AppShellProps {
  sidebar: ReactNode;
  conversation: ReactNode;
  workbench: ReactNode;
}

export function AppShell({ sidebar, conversation, workbench }: AppShellProps) {
  const workbenchMode = useAppStore((s) => s.workbenchMode);

  if (workbenchMode === "closed") {
    return (
      <div className="flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
        {sidebar}
        <main className="flex min-w-0 flex-1 overflow-hidden">{conversation}</main>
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
        <PanelResizeHandle className="w-1 bg-border hover:bg-primary/40 transition-colors" />
        <Panel defaultSize={46} minSize={28} maxSize={66} className="min-w-0">
          <div className="h-full min-h-0 overflow-hidden">{workbench}</div>
        </Panel>
      </PanelGroup>
    </div>
  );
}

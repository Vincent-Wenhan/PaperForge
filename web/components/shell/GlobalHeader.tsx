"use client";

import { useEffect, useState } from "react";
import { useTheme } from "@/lib/useTheme";
import { useToast } from "@/lib/toast";
import { runStatusLabel } from "@/lib/presentation";
import type { Run } from "@/lib/store";
import { DebugDrawer } from "./DebugDrawer";

interface GlobalHeaderProps {
  onToggleCommandPalette?: () => void;
  onToggleSidebar?: () => void;
  sidebarExpanded?: boolean;
  currentRun?: Run | null;
  connectionStatus?: "connected" | "connecting" | "reconnecting" | "offline" | "error";
}

const CONNECTION_LABEL: Record<NonNullable<GlobalHeaderProps["connectionStatus"]>, string> = {
  connected: "Connected",
  connecting: "Connecting",
  reconnecting: "Reconnecting",
  offline: "Offline",
  error: "Connection issue",
};

function connectionDotClass(status: NonNullable<GlobalHeaderProps["connectionStatus"]>) {
  switch (status) {
    case "connected":
      return "bg-emerald-500";
    case "connecting":
    case "reconnecting":
      return "bg-amber-500";
    default:
      return "bg-destructive";
  }
}

export function GlobalHeader({
  onToggleCommandPalette,
  onToggleSidebar,
  sidebarExpanded,
  currentRun,
  connectionStatus = "connected",
}: GlobalHeaderProps) {
  const { theme, toggleTheme } = useTheme();
  const { toast } = useToast();
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
  }, []);

  // Ponytail: inline keyboard shortcut registration — no library needed.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Don't trigger when typing in inputs/textareas
      const target = e.target as HTMLElement;
      if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;

      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "B") {
        e.preventDefault();
        onToggleSidebar?.();
      }
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === "L") {
        e.preventDefault();
        toast({
          title: "Coming soon",
          description: "Run list focus shortcut",
        });
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onToggleSidebar, toast]);

  return (
    <header className="relative flex items-center justify-between h-10 px-3 border-b border-border bg-background">
      <div className="flex items-center gap-2">
        {onToggleSidebar && (
          <button
            onClick={onToggleSidebar}
            className="p-1.5 hover:bg-accent rounded text-sm"
            aria-label="Toggle sidebar"
            aria-controls="app-sidebar"
            aria-expanded={sidebarExpanded ?? true}
          >
            ☰
          </button>
        )}
        <button
          onClick={onToggleCommandPalette}
          className="flex-1 max-w-sm text-left px-2 py-1 text-xs text-muted-foreground hover:bg-accent rounded border border-border bg-muted/30"
        >
          Search or run a command... (Ctrl+K)
        </button>
        <span className="hidden md:inline text-xs font-semibold text-muted-foreground">PaperForge</span>
        {currentRun && (
          <div className="hidden lg:flex items-center gap-2 text-xs" aria-label="Current run status">
            <span className="max-w-48 truncate font-medium" title={currentRun.title}>{currentRun.title}</span>
            <span className="text-muted-foreground">{runStatusLabel(currentRun.status)}</span>
            {currentRun.phase && <span className="text-muted-foreground">· {currentRun.phase}</span>}
          </div>
        )}
      </div>
      <div className="flex items-center gap-1">
        <span className={`hidden sm:inline-flex items-center gap-1 px-2 py-1 text-[11px] ${connectionStatus === "error" ? "text-destructive" : "text-muted-foreground"}`}>
          <span className={`h-1.5 w-1.5 rounded-full ${connectionDotClass(connectionStatus)}`} />
          {CONNECTION_LABEL[connectionStatus]}
        </span>
        <DebugDrawer />
        <button
          onClick={toggleTheme}
          className="px-2 py-1 text-xs rounded hover:bg-accent"
          title="Toggle theme"
          aria-label="Toggle theme"
        >
          {mounted && theme === "dark" ? "☀" : "☾"}
        </button>
      </div>
    </header>
  );
}

"use client";

import { useEffect, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Sidebar } from "../Sidebar";
import { CommandPalette } from "../dialogs/CommandPalette";
import { GlobalHeader } from "./GlobalHeader";
import { useIsMobile } from "@/lib/useMediaQuery";
import { useLibrary } from "@/lib/useLibrary";
import { api } from "@/lib/api";
import { useToast } from "@/lib/toast";

type LibraryView = ReturnType<typeof useLibrary> & { newRun: () => Promise<void>; creating: boolean };

export function LibraryShell({ children, onLibraryChanged }: {
  children: (view: LibraryView) => ReactNode;
  onLibraryChanged?: () => void;
}) {
  const library = useLibrary();
  const router = useRouter();
  const { toast } = useToast();
  const mobile = useIsMobile();
  const [drawer, setDrawer] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [palette, setPalette] = useState(false);
  const [creating, setCreating] = useState(false);
  const toggleSidebar = () => mobile ? setDrawer((v) => !v) : setCollapsed((v) => !v);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "k") {
        e.preventDefault();
        setPalette((v) => !v);
      }
      if (e.key === "Escape") setDrawer(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const newRun = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const run = await api.createRun("New Run");
      router.push(`/runs/${run.id}`);
    } catch (err) {
      toast({ title: "Could not create session", description: String(err), variant: "error" });
      setCreating(false);
    }
  };
  return (
    <div className="flex h-dvh min-h-0 flex-col">
      <GlobalHeader onToggleCommandPalette={() => setPalette(true)} onToggleSidebar={toggleSidebar}
        sidebarExpanded={mobile ? drawer : !collapsed} />
      <div className="flex min-h-0 flex-1">
        <Sidebar library={library.papers} onNewRun={newRun} onSelectRun={(id) => router.push(`/runs/${id}`)}
          onOpenPaper={(id) => router.push(`/library/${id}`)}
          onLibraryChanged={() => { void library.reload(); onLibraryChanged?.(); }}
          open={drawer} onCloseMobile={() => setDrawer(false)} collapsed={collapsed} onToggleCollapse={toggleSidebar} />
        <main className="min-w-0 flex-1 overflow-y-auto">
          {library.error && <div role="alert" className="border-b border-border px-6 py-3 text-sm">
            Could not load papers. {library.error} <button className="underline" onClick={library.reload}>Retry</button>
          </div>}
          {children({ ...library, newRun, creating })}
        </main>
      </div>
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
    </div>
  );
}

"use client";

import { useState } from "react";
import { Dialog } from "../dialogs/Dialog";
import { api, buildUrl } from "@/lib/api";
import type { EditorTab } from "@/lib/workbench/types";

type Action = "file" | "directory" | "rename" | "delete";
const labels: Record<Action, string> = { file: "New file", directory: "New folder", rename: "Rename or move", delete: "Delete" };

export function FileActions({ appId, runId, sandboxId, activePath, tabs, onChanged }: {
  appId?: string; runId?: string; sandboxId?: string;
  activePath: string | null; tabs: EditorTab[];
  onChanged: (removed?: string, open?: string) => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [action, setAction] = useState<Action>("file");
  const [path, setPath] = useState("");
  const [destination, setDestination] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!appId && !sandboxId) return null;
  const zip = appId ? `/api/apps/${appId}/download${runId ? `?run_id=${encodeURIComponent(runId)}` : ""}`
    : `/api/files/sandboxes/${sandboxId}/download`;
  function select(next: Action) {
    setAction(next);
    setPath((next === "rename" || next === "delete") ? activePath ?? "" : "");
    setDestination("");
    setError("");
  }
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    const source = path.trim();
    const target = destination.trim();
    setBusy(true);
    setError("");
    try {
      const modifies = action === "rename" || action === "delete";
      if (modifies && tabs.some((t) => (t.path === source || t.path.startsWith(source + "/")) && (t.dirty || t.saveState === "saving"))) {
        throw new Error("Save or close the affected tabs first.");
      }
      if (action === "delete") {
        if (appId) await api.deleteAppEntry(appId, source, runId);
        else await api.deleteEntry(sandboxId!, source);
      } else if (action === "rename") {
        if (appId) await api.renameAppEntry(appId, source, target, runId);
        else await api.renameEntry(sandboxId!, source, target);
      } else {
        const entry = { path: source, type: action };
        if (appId) await api.createAppEntry(appId, entry, runId);
        else await api.createEntry(sandboxId!, entry);
      }
      const next = action === "file" ? source : action === "rename" && activePath &&
        (activePath === source || activePath.startsWith(source + "/")) ? target + activePath.slice(source.length) : undefined;
      await onChanged(modifies ? source : undefined, next);
      setOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }
  return <>
    <button className="btn-ghost" title="Manage files" aria-label="Manage files"
      onClick={() => { select("file"); setOpen(true); }}>⋯</button>
    {open && <Dialog open={open} title="Manage files" onClose={() => { if (!busy) setOpen(false); }}>
      <form onSubmit={submit} className="space-y-3">
        <label className="block">Action<select className="form-field" value={action} disabled={busy}
          onChange={(e) => select(e.target.value as Action)}>
          {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></label>
        <label className="block">Workspace path<input required className="form-field" value={path} disabled={busy}
          placeholder="app/page.tsx" onChange={(e) => setPath(e.target.value)} /></label>
        {action === "rename" && <label className="block">New path<input required className="form-field"
          disabled={busy} value={destination} onChange={(e) => setDestination(e.target.value)} /></label>}
        {action === "delete" && <p>Deleting a folder also deletes its contents.</p>}
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <div className="flex items-center justify-between gap-2">
          <a className="underline" href={buildUrl(zip)} download>Download ZIP</a>
          <button disabled={busy || !path.trim() || (action === "rename" && !destination.trim())}
            className={`rounded px-3 py-2 text-white disabled:opacity-50 ${action === "delete" ? "bg-destructive" : "bg-zinc-800"}`}>
            {busy ? "Working…" : labels[action]}
          </button>
        </div>
      </form>
    </Dialog>}
  </>;
}

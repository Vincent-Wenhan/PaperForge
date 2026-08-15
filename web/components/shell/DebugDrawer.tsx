"use client";

import { useState } from "react";
import { useAppStore } from "@/lib/store";
import type { Event } from "@/lib/store";

// Internal diagnostics drawer, closed by default (doc §9 "Product status +
// Debug Drawer"). Surfaces raw connection state, cursor, run status/phase, and
// the tail of the event ring buffer. This is a developer tool — it deliberately
// shows internal values the normal UI masks.
export function DebugDrawer() {
  const [open, setOpen] = useState(false);
  const currentRun = useAppStore((s) => s.currentRun);
  const connection = useAppStore((s) => s.connection);
  const lastSeq = useAppStore((s) => s.lastSeq);
  const events = useAppStore((s) => s.events);
  const tasks = useAppStore((s) => s.tasks);
  const steps = useAppStore((s) => s.steps);

  const runStatus = currentRun?.status ?? "—";
  const runPhase = currentRun?.phase ?? "—";

  return (
    <>
      <button
        onClick={() => setOpen((v) => !v)}
        className="px-2 py-1 text-xs rounded hover:bg-accent"
        aria-label="Toggle debug drawer"
        aria-expanded={open}
        title="Debug drawer"
      >
        {open ? "✕" : "⚙"}
      </button>

      {open && (
        <div
          className="absolute right-2 top-12 z-30 w-80 max-h-[70vh] overflow-y-auto rounded-lg border border-border bg-background shadow-xl p-3 text-xs font-mono"
          role="dialog"
          aria-label="Debug drawer"
        >
          <div className="space-y-3">
            <section>
              <h4 className="font-semibold mb-1 text-muted-foreground uppercase text-[10px]">Connection</h4>
              <div>state: {connection}</div>
              <div>last_seq: {lastSeq}</div>
            </section>

            <section>
              <h4 className="font-semibold mb-1 text-muted-foreground uppercase text-[10px]">Run</h4>
              <div>status: {runStatus}</div>
              <div>phase: {runPhase}</div>
            </section>

            <section>
              <h4 className="font-semibold mb-1 text-muted-foreground uppercase text-[10px]">
                Tasks ({tasks.length})
              </h4>
              {tasks.length === 0 && <div className="text-muted-foreground">none</div>}
              {tasks.slice(-10).map((t) => (
                <div key={t.id} className="truncate">
                  {t.id} · {t.status}
                  {t.phase ? ` · ${t.phase}` : ""}
                </div>
              ))}
            </section>

            <section>
              <h4 className="font-semibold mb-1 text-muted-foreground uppercase text-[10px]">
                Steps ({steps.length})
              </h4>
              {steps.length === 0 && <div className="text-muted-foreground">none</div>}
              {steps.slice(-10).map((s) => (
                <div key={s.id} className="truncate">
                  {s.id} · {s.status} · {s.title ?? s.kind ?? ""}
                </div>
              ))}
            </section>

            <section>
              <h4 className="font-semibold mb-1 text-muted-foreground uppercase text-[10px]">
                Events ({events.length})
              </h4>
              {events.length === 0 && <div className="text-muted-foreground">none</div>}
              {events.slice(-25).map((e: Event) => (
                <div key={e.id} className="border-b border-border/50 py-0.5">
                  <div>
                    seq {e.seq} · {e.type}
                  </div>
                  <div className="text-muted-foreground break-all">
                    {extractTaskId(e.data)}
                    {safeSummary(e.data)}
                  </div>
                </div>
              ))}
            </section>
          </div>
        </div>
      )}
    </>
  );
}

function extractTaskId(data: unknown): string {
  const d = data as Record<string, unknown> | null;
  if (!d || typeof d !== "object") return "";
  const id = d.task_id ?? d.taskId;
  return id ? `task=${id} ` : "";
}

function safeSummary(data: unknown): string {
  try {
    const s = JSON.stringify(data);
    return s && s !== "{}" ? s : "";
  } catch {
    return String(data);
  }
}

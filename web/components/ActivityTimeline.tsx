"use client";

import { useState } from "react";
import type { ActivityItem } from "@/lib/project-turns";

// Central presentation map: raw tool names are never shown to the user in the
// normal view (doc 7.3). Expand for raw args/result.
const TOOL_PRESENTATION: Record<string, { running: string; completed: string; category: string }> = {
  parse_paper: { running: "Reading and structuring the paper", completed: "Paper structure extracted", category: "research" },
  compose_capabilities: { running: "Combining paper capabilities", completed: "Capabilities composed", category: "planning" },
  plan_product: { running: "Drafting the product plan", completed: "Product plan drafted", category: "planning" },
  generate_nextjs_app: { running: "Generating the Next.js app", completed: "App generated", category: "code" },
  verify_app: { running: "Verifying the generated app", completed: "Verification complete", category: "verification" },
  run_in_sandbox: { running: "Starting the preview sandbox", completed: "Preview ready", category: "runtime" },
};

function toolTitle(item: ActivityItem, done: boolean): string {
  const name = item.toolName ?? item.title;
  const p = TOOL_PRESENTATION[name];
  if (!p) return name;
  return done ? p.completed : p.running;
}

const STEP_ICON: Record<string, string> = {
  queued: "○",
  running: "●",
  completed: "✓",
  failed: "✗",
};

function statusColor(status: string): string {
  if (status === "failed") return "text-destructive";
  if (status === "completed") return "text-green-600";
  if (status === "running") return "text-blue-500";
  return "text-muted-foreground";
}

function RowIcon({ status }: { status: ActivityItem["status"] }) {
  return <span className={statusColor(status)}>{STEP_ICON[status] ?? "○"}</span>;
}

function StepRow({ item }: { item: ActivityItem }) {
  const running = item.status === "running";
  return (
    <div className="flex items-start gap-2 text-xs py-0.5">
      <RowIcon status={item.status} />
      <span className="font-medium">{item.title}</span>
      {running && item.metadata?.percent !== undefined && (
        <span className="text-muted-foreground">{Math.round(Number(item.metadata.percent))}%</span>
      )}
      {item.status === "failed" && item.summary && (
        <span className="text-destructive truncate">{item.summary}</span>
      )}
      {item.summary && item.status === "completed" && (
        <span className="text-muted-foreground truncate">{item.summary}</span>
      )}
    </div>
  );
}

function ToolRow({ item }: { item: ActivityItem }) {
  const [expanded, setExpanded] = useState(false);
  const done = item.status === "completed";

  return (
    <div className="border border-border rounded-lg overflow-hidden">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full px-3 py-1.5 bg-muted/40 flex items-center justify-between text-xs hover:bg-muted"
      >
        <span className={"flex items-center gap-2 " + statusColor(done ? "completed" : "running")}>
          <span>{done ? "✓" : "●"}</span>
          <span className="font-medium">{toolTitle(item, done)}</span>
        </span>
        <span className="text-muted-foreground">{expanded ? "▲" : "▼"}</span>
      </button>
      {expanded && (
        <div className="p-2 space-y-2">
          {item.args !== undefined && <Details label="Input" value={item.args} />}
          {done && item.result !== undefined && <Details label="Output" value={item.result} />}
        </div>
      )}
    </div>
  );
}

function Details({ label, value }: { label: string; value: unknown }) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return (
    <div>
      <div className="text-xs font-semibold mb-1">{label}</div>
      <pre className="text-xs overflow-x-auto bg-muted/30 p-2 rounded max-h-48 overflow-y-auto whitespace-pre-wrap break-words">
        {text}
      </pre>
    </div>
  );
}

export function ActivityTimeline({ items }: { items: ActivityItem[] }) {
  if (items.length === 0) return null;
  return (
    <div className="my-2 space-y-1.5">
      {items.map((item, i) =>
        item.type === "tool" ? (
          <ToolRow key={item.id + i} item={item} />
        ) : (
          <StepRow key={item.id + i} item={item} />
        ),
      )}
    </div>
  );
}

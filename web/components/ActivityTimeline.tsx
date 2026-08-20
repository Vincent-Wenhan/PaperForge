"use client";

import { useState } from "react";
import type { ActivityItem, WorkbenchTarget } from "@/lib/project-turns";

// Central presentation map: raw tool names are never shown to the user in the
// normal view (doc 7.3). Expand for raw args/result. Unknown tools collapse to
// safe generic copy; their raw name only ever appears in Details/Debug Drawer.
const TOOL_PRESENTATION: Record<string, { running: string; completed: string; failed: string; category: string }> = {
  parse_paper: { running: "Reading and structuring the paper", completed: "Paper structure extracted", failed: "Could not parse the paper", category: "research" },
  compose_capabilities: { running: "Combining paper capabilities", completed: "Capabilities composed", failed: "Could not compose capabilities", category: "planning" },
  plan_product: { running: "Drafting the product plan", completed: "Product plan drafted", failed: "Could not draft the product plan", category: "planning" },
  generate_nextjs_app: { running: "Generating the Next.js app", completed: "App generated", failed: "App generation failed", category: "code" },
  verify_app: { running: "Verifying the generated app", completed: "Verification complete", failed: "Verification failed", category: "verification" },
  run_in_sandbox: { running: "Starting the preview sandbox", completed: "Preview ready", failed: "Preview failed", category: "runtime" },
};

const GENERIC_TOOL = {
  running: "Running a tool",
  completed: "Tool completed",
  failed: "Tool failed",
  category: "tool",
};

function toolText(item: Extract<ActivityItem, { kind: "tool" }>): string {
  const p = TOOL_PRESENTATION[item.toolName] ?? GENERIC_TOOL;
  if (item.status === "failed") return p.failed;
  if (item.status === "completed") return p.completed;
  return p.running;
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

const KIND_ICON: Record<string, string> = {
  step: "○",
  artifact: "📦",
  file: "📄",
  preview: "👁",
  verification: "🧪",
};

type SimpleKind = Extract<ActivityItem, { kind: "artifact" | "file" | "preview" | "verification" }>;

function SimpleKindRow({ item, onOpen }: { item: SimpleKind; onOpen?: (t: WorkbenchTarget) => void }) {
  const label = item.type === "artifact" ? item.title
    : item.type === "file" ? item.title
    : item.type === "preview" ? "Preview ready"
    : "Verification complete";
  const target =
    item.type === "artifact" ? { tab: "artifacts" as const }
    : item.type === "file" ? item.changeKind === "changed" ? { tab: "changes" as const, filePath: item.filePath } : { tab: "code" as const, filePath: item.filePath }
    : item.type === "preview" ? { tab: "preview" as const }
    : { tab: "tests" as const };

  const clickable = target && onOpen;
  const inner = (
    <div className="flex items-start gap-2 text-xs py-0.5">
      <span className={statusColor(item.status)}>{KIND_ICON[item.kind] ?? "○"}</span>
      <span className="font-medium">{label}</span>
    </div>
  );

  return clickable ? (
    <button onClick={() => onOpen!(target!)} className="w-full text-left hover:bg-accent rounded px-1 py-0.5">
      {inner}
    </button>
  ) : (
    inner
  );
}

function StepRow({ item }: { item: Extract<ActivityItem, { kind: "step" }> }) {
  const running = item.status === "running";
  return (
    <div className="flex items-start gap-2 text-xs py-0.5">
      <RowIcon status={item.status} />
      <span className="font-medium">{item.title}</span>
      {running && item.step.percent !== undefined && (
        <span className="text-muted-foreground">{Math.round(item.step.percent)}%</span>
      )}
      {item.status === "failed" && item.step.summary && (
        <span className="text-destructive truncate">{item.step.summary}</span>
      )}
      {item.step.summary && item.status === "completed" && (
        <span className="text-muted-foreground truncate">{item.step.summary}</span>
      )}
    </div>
  );
}

function ToolRow({ item }: { item: Extract<ActivityItem, { kind: "tool" }> }) {
  const [expanded, setExpanded] = useState(false);
  const done = item.status !== "running";
  const failed = item.status === "failed";

  return (
    <div className="border border-border rounded-lg overflow-hidden">
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full px-3 py-1.5 bg-muted/40 flex items-center justify-between text-xs hover:bg-muted"
      >
        <span className={"flex items-center gap-2 " + statusColor(failed ? "failed" : done ? "completed" : "running")}>
          <span>{failed ? "✗" : done ? "✓" : "●"}</span>
          <span className="font-medium">{toolText(item)}</span>
        </span>
        <span className="text-muted-foreground">{expanded ? "▲" : "▼"}</span>
      </button>
      {expanded && (
        <div className="p-2 space-y-2">
          {item.args !== undefined && <Details label="Input" value={item.args} />}
          {done && item.result !== undefined && <Details label="Output" value={item.result} />}
          {/* Raw tool name only surfaces in Details, never in the row label. */}
          {TOOL_PRESENTATION[item.toolName] === undefined && (
            <div className="text-[11px] text-muted-foreground">tool: {item.toolName}</div>
          )}
        </div>
      )}
    </div>
  );
}

function ChangeSetRow({ item, onOpen }: { item: Extract<ActivityItem, { kind: "changeSet" }>; onOpen?: (t: WorkbenchTarget) => void }) {
  const source = item.source === "restore" ? "restore" : "user";
  const summary =
    item.summary ??
    `Changed ${item.fileCount} file${item.fileCount === 1 ? "" : "s"} · +${item.additions} −${item.deletions}`;
  return (
    <button
      onClick={() => onOpen?.({ tab: "changes", revisionId: item.revisionId })}
      className="w-full text-left flex items-center gap-2 text-xs py-0.5 px-1 rounded hover:bg-accent"
    >
      <span className="text-green-600">✦</span>
      <span className="font-medium">{item.title}</span>
      <span className="text-muted-foreground">
        {source === "restore" ? "restored" : "edited"} · {summary}
      </span>
      {item.verificationStatus && (
        <span className={item.verificationStatus === "passed" ? "text-green-600" : "text-destructive"}>
          · {item.verificationStatus === "passed" ? "Build passed" : "Checks failed"}
        </span>
      )}
    </button>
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

export function ActivityTimeline({
  items,
  onOpen,
}: {
  items: ActivityItem[];
  onOpen?: (target: WorkbenchTarget) => void;
}) {
  if (items.length === 0) return null;
  return (
    <div className="my-2 space-y-1.5">
      {items.map((item, i) => {
        if (item.type === "tool") return <ToolRow key={item.id + i} item={item} />;
        if (item.type === "step") return <StepRow key={item.id + i} item={item} />;
        if (item.type === "approval") return null; // rendered as ApprovalCard by the caller
        if (item.type === "changeSet") return <ChangeSetRow key={item.id + i} item={item} onOpen={onOpen} />;
        return <SimpleKindRow key={item.id + i} item={item} onOpen={onOpen} />;
      })}
    </div>
  );
}

import type { Task } from "./contracts";
import type { AgentStep, Approval, Artifact, Message, Event } from "./store";
import { normalizeEventTimestamp } from "./timestamps";
import type { WorkbenchTarget } from "./workbench/types";

export type { WorkbenchTarget } from "./workbench/types";

// Unified conversation-turn projection (doc §7.1). Turns are derived purely
// from durable entities (tasks/messages/steps/approvals/artifacts/events)
// keyed by task_id. The consuming component must NOT stitch arrays across
// entities — every association lives here so the result is refresh-consistent.

export type ActivityItem = {
  id: string;
  status: "queued" | "running" | "completed" | "failed";
  timestamp?: string;
} & (
  | {
      type: "tool";
      kind: "tool";
      toolName: string;
      args?: unknown;
      result?: unknown;
      resultStatus?: "completed" | "failed";
    }
  | {
      type: "step";
      kind: "step";
      step: AgentStep;
      title: string;
    }
  | {
      type: "approval";
      kind: "approval";
      approval: Approval;
      title: string;
    }
  | {
      type: "artifact";
      kind: "artifact";
      artifact: Artifact;
      title: string;
    }
  | {
      type: "file";
      kind: "file";
      filePath: string;
      changeKind: "created" | "changed";
      title: string;
    }
  | {
      type: "preview";
      kind: "preview";
      previewUrl?: string | null;
      title: string;
    }
  | {
      type: "verification";
      kind: "verification";
      reportId?: string;
      passed?: boolean;
      title: string;
    }
  | {
      type: "changeSet";
      kind: "changeSet";
      revisionId: string;
      source: string;
      fileCount: number;
      additions: number;
      deletions: number;
      summary?: string;
      verificationStatus?: "passed" | "failed";
      title: string;
    }
);

export interface ConversationTurn {
  id: string;
  task: Task;
  userMessage: Message | null;
  assistantMessages: Message[];
  toolMessages: Message[];
  activityItems: ActivityItem[];
  approvals: Approval[];
  artifacts: Artifact[];
  status: Task["status"];
  startedAt?: string;
  updatedAt?: string | null;
  completedAt?: string | null;
  durationMs?: number;
  isLegacy: boolean;
}

function taskIdOf(item: { task_id?: string }): string {
  return item.task_id ?? "untracked";
}

function groupByTask<T>(items: T[], getTaskId: (item: T) => string): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const key = getTaskId(item);
    const group = map.get(key);
    if (group) group.push(item);
    else map.set(key, [item]);
  }
  return map;
}

function compareIso(a: string | undefined, b: string | undefined): number {
  if (!a && !b) return 0;
  if (!a) return 1;
  if (!b) return -1;
  return a < b ? -1 : a > b ? 1 : 0;
}

// Deterministic total order: primary sort by timestamp, tie-break by a stable
// id so equal-timestamp items (and items with no timestamp) never shuffle
// between renders or across reloads.
function compareActivity(a: ActivityItem, b: ActivityItem): number {
  const byTs = compareIso(a.timestamp, b.timestamp);
  if (byTs !== 0) return byTs;
  return compareIso(a.id, b.id);
}

// A tool result message may itself carry a failure marker (structural result or
// message status), which overrides the default "completed" once a result exists.
function toolFailed(resultMsg: Message | undefined): boolean {
  if (!resultMsg) return false;
  if (resultMsg.status === "failed") return true;
  const content = resultMsg.content ?? "";
  if (typeof content === "string") {
    const trimmed = content.trim();
    if (!trimmed) return false;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") {
        if (parsed.ok === false) return true;
        if (parsed.error !== undefined && parsed.error !== null) return true;
        if (parsed.status && String(parsed.status).toLowerCase() === "failed") return true;
      }
    } catch {
      // not JSON — not a failure signal
    }
  }
  return false;
}

function buildActivities(
  assistantMessages: Message[],
  toolMessages: Message[],
  steps: AgentStep[],
  approvals: Approval[],
  artifacts: Artifact[],
  events: Event[],
): ActivityItem[] {
  const items: ActivityItem[] = [];

  // Tool activities: assistant tool_calls paired with role="tool" results via
  // tool_call_id, even when the tool message is not in assistantMessages.
  const results = new Map(
    toolMessages.filter((m) => m.tool_call_id).map((m) => [m.tool_call_id!, m]),
  );
  for (const message of assistantMessages) {
    const calls = Array.isArray(message.tool_calls)
      ? message.tool_calls
      : [];
    for (const call of calls) {
      const c = call as { id?: string; name?: string; args?: unknown };
      const id = c.id ?? `${message.id}-${c.name ?? ""}`;
      const resultMsg = results.get(id);
      const failed = toolFailed(resultMsg);
      items.push({
        type: "tool",
        kind: "tool",
        id,
        toolName: c.name ?? "tool",
        args: c.args,
        result: resultMsg?.content,
        resultStatus: failed ? "failed" : undefined,
        status: resultMsg ? (failed ? "failed" : "completed") : "running",
        timestamp: resultMsg?.created_at ?? message.created_at,
      });
    }
  }

  for (const step of steps) {
    items.push({
      type: "step",
      kind: "step",
      id: step.id,
      step,
      title: step.title ?? step.kind ?? step.id.slice(0, 12),
      status: step.status === "pending" ? "queued" : step.status,
      timestamp: undefined,
    } satisfies Extract<ActivityItem, { kind: "step" }>);
  }

  // Approvals are only ActivityItems; the ApprovalCard is rendered by the
  // caller as their interactive view, never duplicated as a plain step row.
  for (const approval of approvals) {
    items.push({
      type: "approval",
      kind: "approval",
      id: approval.approval_id ?? approval.id ?? `approval-${approval.tool}`,
      approval,
      title: approval.tool_name ?? approval.tool ?? "Approval",
      status:
        approval.status === "pending"
          ? "running"
          : approval.status === "approved"
            ? "completed"
            : "failed",
      timestamp: approval.created_at,
    } satisfies Extract<ActivityItem, { kind: "approval" }>);
  }

  for (const artifact of artifacts) {
    items.push({
      type: "artifact",
      kind: "artifact",
      id: artifact.id,
      artifact,
      title: artifact.type,
      status: "completed",
      timestamp: artifact.created_at,
    } satisfies Extract<ActivityItem, { kind: "artifact" }>);
  }

  // file.created / file.changed / preview.ready / verification.completed
  // arrive as events, not durable entities, so they are projected from the
  // event log. They carry their own task_id when present.
  const eventTimestamp = (e: Event): string | undefined =>
    normalizeEventTimestamp(e.ts);

  // Colocate each verification.completed with the change set it verifies. The
  // revision_id on the event (set by run_incremental_checks) links a check to
  // the save that triggered it; rendered as "Build passed" / "Checks failed".
  const verificationByRevision = new Map<string, { passed: boolean; reportId?: string }>();
  for (const event of events) {
    if (event.type !== "verification.completed") continue;
    const d = event.data ?? {};
    const rev = typeof d.revision_id === "string" ? d.revision_id : undefined;
    if (!rev) continue;
    verificationByRevision.set(rev, {
      passed: d.passed === true,
      reportId: typeof d.report_id === "string" ? d.report_id : undefined,
    });
  }

  for (const event of events) {
    const data = event.data ?? {};
    switch (event.type) {
      case "file.created":
      case "file.changed": {
        const filePath = typeof data.path === "string" ? data.path : undefined;
        if (!filePath) break;
        items.push({
          type: "file",
          kind: "file",
          id: `${event.type}:${filePath}`,
          filePath,
          changeKind: event.type === "file.created" ? "created" : "changed",
          title: filePath,
          status: "completed",
          timestamp: eventTimestamp(event),
        });
        break;
      }
      case "preview.ready": {
        items.push({
          type: "preview",
          kind: "preview",
          id: "preview.ready",
          previewUrl: typeof data.preview_url === "string" ? data.preview_url : (data.preview_url ?? null),
          title: "Preview ready",
          status: "completed",
          timestamp: eventTimestamp(event),
        });
        break;
      }
      case "verification.completed": {
        items.push({
          type: "verification",
          kind: "verification",
          id: typeof data.report_id === "string" ? `verification:${data.report_id}` : "verification.completed",
          reportId: typeof data.report_id === "string" ? data.report_id : undefined,
          passed: typeof data.passed === "boolean" ? data.passed : undefined,
          title: "Verification complete",
          status: data.passed === false ? "failed" : "completed",
          timestamp: eventTimestamp(event),
        });
        break;
      }
      case "artifact.updated": {
        // §8.6 Change Set: a user/restore save emits artifact.updated with a
        // nested payload {artifact_id, data: {revision_id, source, changed_files}}.
        const inner = (data.data ?? {}) as Record<string, any>;
        const revisionId = typeof inner.revision_id === "string" ? inner.revision_id : undefined;
        if (!revisionId) break;
        const changeId = `changeset:${revisionId}`;
        // A verification.completed scoped to this revision stamps pass/fail
        // onto the change set (Build passed / Checks failed) instead of leaving
        // the check result as a separate, unlinked activity row.
        const verification = verificationByRevision.get(revisionId);
        items.push({
          type: "changeSet",
          kind: "changeSet",
          id: changeId,
          revisionId,
          source: typeof inner.source === "string" ? inner.source : "user",
          fileCount: Array.isArray(inner.changed_files) ? inner.changed_files.length : 1,
          additions: typeof inner.additions === "number" ? inner.additions : 0,
          deletions: typeof inner.deletions === "number" ? inner.deletions : 0,
          summary: typeof inner.summary === "string" ? inner.summary : undefined,
          verificationStatus: verification?.passed === undefined ? undefined : verification.passed ? "passed" : "failed",
          title: "Workspace updated",
          status: "completed",
          timestamp: eventTimestamp(event),
        });
        break;
      }
      default:
        break;
    }
  }

  return items.sort(compareActivity);
}

function deriveTimestamps(task: Task | null) {
  const startedAt = task?.created_at;
  const completedAt = task?.completed_at ?? null;
  const updatedAt = task?.updated_at ?? startedAt;
  let durationMs: number | undefined;
  if (startedAt && completedAt) {
    const s = Date.parse(startedAt);
    const e = Date.parse(completedAt);
    if (!Number.isNaN(s) && !Number.isNaN(e)) durationMs = Math.max(0, e - s);
  }
  return { startedAt, updatedAt, completedAt, durationMs };
}

export function projectConversationTurns(input: {
  tasks: Task[];
  messages: Message[];
  steps: AgentStep[];
  approvals: Approval[];
  artifacts: Artifact[];
  events?: Event[];
}): ConversationTurn[] {
  const { tasks, messages, steps, approvals, artifacts, events = [] } = input;

  const messageByTask = groupByTask(messages, taskIdOf);
  const stepByTask = groupByTask(steps, taskIdOf);
  const approvalByTask = groupByTask(approvals, taskIdOf);
  const artifactByTask = groupByTask(artifacts, taskIdOf);
  const eventByTask = groupByTask(events, (e) => e.task_id ?? e.data?.task_id ?? e.data?.taskId ?? "untracked");

  const referencedIds = new Set<string>();
  for (const id of messageByTask.keys()) if (id !== "untracked") referencedIds.add(id);
  for (const id of stepByTask.keys()) if (id !== "untracked") referencedIds.add(id);
  for (const id of approvalByTask.keys()) if (id !== "untracked") referencedIds.add(id);
  for (const id of artifactByTask.keys()) if (id !== "untracked") referencedIds.add(id);
  for (const id of eventByTask.keys()) if (id !== "untracked") referencedIds.add(id);

  const turns: ConversationTurn[] = [];
  const seen = new Set<string>();

  const taskById = new Map<string, Task>();
  for (const task of tasks) {
    const id = task.id ?? task.task_id ?? "";
    if (id) taskById.set(id, task);
  }

  const buildTurn = (id: string, task: Task | null): void => {
    if (seen.has(id)) return;
    seen.add(id);
    const taskMessages = messageByTask.get(id) || [];
    const assistantMessages = taskMessages.filter((m) => m.role === "assistant");
    const toolMessages = taskMessages.filter((m) => m.role === "tool");
    const { startedAt, updatedAt, completedAt, durationMs } = deriveTimestamps(task);
    // A turn with no task row is legacy/untracked — its status is only claimed
    // once an explicit completed task exists, never synthesized.
    const hasTask = task !== null;
    turns.push({
      id,
      task: task ?? { id, status: "queued" },
      userMessage: taskMessages.find((m) => m.role === "user") ?? null,
      assistantMessages,
      toolMessages,
      activityItems: buildActivities(
        assistantMessages,
        toolMessages,
        (stepByTask.get(id) || []) as AgentStep[],
        approvalByTask.get(id) || [],
        artifactByTask.get(id) || [],
        eventByTask.get(id) || [],
      ),
      approvals: approvalByTask.get(id) || [],
      artifacts: artifactByTask.get(id) || [],
      status: hasTask ? task?.status ?? "queued" : "queued",
      startedAt,
      updatedAt,
      completedAt,
      durationMs,
      isLegacy: !hasTask,
    });
  };

  for (const task of tasks) {
    const id = task.id ?? task.task_id ?? "";
    if (!id) continue;
    buildTurn(id, task);
  }

  for (const id of referencedIds) {
    if (!seen.has(id)) buildTurn(id, taskById.get(id) ?? null);
  }

  // Legacy / untracked entities (no task_id) land in a single turn. It is
  // never marked completed — there is no task row proving completion.
  const untrackedCount =
    (messageByTask.get("untracked") || []).length +
    (stepByTask.get("untracked") || []).length +
    (approvalByTask.get("untracked") || []).length +
    (artifactByTask.get("untracked") || []).length +
    (eventByTask.get("untracked") || []).length;

  if (untrackedCount > 0) {
    buildTurn("untracked", null);
  }

  return turns;
}

// Backward-compatible alias so existing callers (ConversationPane) keep
// working without a rewrite. Prefer projectConversationTurns for new code.
export function projectTurns(
  tasks: Task[],
  messages: Message[],
  steps: AgentStep[],
  approvals: Approval[],
  artifacts: Artifact[],
): ConversationTurn[] {
  return projectConversationTurns({ tasks, messages, steps, approvals, artifacts });
}

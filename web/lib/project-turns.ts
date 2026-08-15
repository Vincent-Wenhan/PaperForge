import type { Task } from "./contracts";
import type { AgentStep, Approval, Artifact, Message } from "./store";

// Unified conversation-turn projection (doc §7.1). Turns are derived purely
// from durable entities (tasks/messages/steps/approvals/artifacts) keyed by
// task_id. The consuming component must NOT stitch arrays across entities —
// every association lives here so the result is refresh-consistent.

export interface ActivityItem {
  type: "tool" | "step" | "approval" | "error";
  id: string;
  kind: ActivityItem["type"];
  title: string;
  summary?: string;
  status: "queued" | "running" | "completed" | "failed";
  timestamp?: string;
  durationMs?: number;
  metadata?: Record<string, unknown>;
  target?: { tab: string; [key: string]: unknown };
  toolName?: string;
  args?: unknown;
  result?: unknown;
}

export interface ConversationTurn {
  id: string;
  task: Task;
  userMessage: Message | null;
  assistantMessages: Message[];
  toolMessages: Message[];
  activityItems: ActivityItem[];
  approvals: Approval[];
  artifacts: Artifact[];
  verification: unknown | null;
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

function compareActivity(a: ActivityItem, b: ActivityItem): number {
  const at = a.timestamp ?? "";
  const bt = b.timestamp ?? "";
  if (at !== bt) return a.timestamp && b.timestamp ? compareIso(a.timestamp, b.timestamp) : a.timestamp ? -1 : 1;
  return 0;
}

// Stable activity timeline: sort by timestamp, not by kind. Turns store only
// an activityItems list; the component renders it in order.
function buildActivities(
  assistantMessages: Message[],
  toolMessages: Message[],
  steps: AgentStep[],
  approvals: Approval[],
): ActivityItem[] {
  const items: ActivityItem[] = [];

  // Tool activities: assistant tool_calls paired with role="tool" results via
  // tool_call_id, even when the tool message is not in assistantMessages.
  const results = new Map(
    toolMessages.filter((m) => m.tool_call_id).map((m) => [m.tool_call_id!, m]),
  );
  for (const message of assistantMessages) {
    for (const call of message.tool_calls ?? []) {
      const c = call as { id?: string; name?: string; args?: unknown };
      const id = c.id ?? `${message.id}-${c.name ?? ""}-${(message.tool_calls ?? []).indexOf(call)}`;
      const resultMsg = results.get(id);
      items.push({
        type: "tool",
        id,
        kind: "tool",
        title: c.name ?? "tool",
        toolName: c.name ?? "tool",
        args: c.args,
        result: resultMsg?.content,
        status: resultMsg ? "completed" : "running",
        timestamp: message.created_at,
      });
    }
  }

  for (const step of steps) {
    items.push({
      type: "step",
      id: step.id,
      kind: "step",
      title: step.title ?? step.kind ?? step.id.slice(0, 12),
      summary: step.summary,
      status: step.status === "pending" ? "queued" : step.status,
      metadata: step.percent !== undefined ? { percent: step.percent } : undefined,
    });
  }

  for (const approval of approvals) {
    items.push({
      type: "approval",
      id: approval.approval_id ?? approval.id ?? `approval-${approval.tool}`,
      kind: "approval",
      title: approval.tool_name ?? approval.tool ?? "Approval",
      status: approval.status === "pending" ? "running" : approval.status === "approved" ? "completed" : "failed",
      timestamp: approval.created_at,
      metadata: { args: approval.args },
    });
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
  events?: unknown[];
  verificationReports?: unknown[];
}): ConversationTurn[] {
  const { tasks, messages, steps, approvals, artifacts, verificationReports = [] } = input;

  const messageByTask = groupByTask(messages, taskIdOf);
  const stepByTask = groupByTask(steps, taskIdOf);
  const approvalByTask = groupByTask(approvals, taskIdOf);
  const artifactByTask = groupByTask(artifacts, taskIdOf);

  const verificationByTask = new Map<string, unknown[]>();
  for (const report of verificationReports) {
    const task_id = (report as { task_id?: string }).task_id ?? "untracked";
    const list = verificationByTask.get(task_id);
    if (list) list.push(report);
    else verificationByTask.set(task_id, [report]);
  }

  const referencedIds = new Set<string>();
  for (const id of messageByTask.keys()) if (id !== "untracked") referencedIds.add(id);
  for (const id of stepByTask.keys()) if (id !== "untracked") referencedIds.add(id);
  for (const id of approvalByTask.keys()) if (id !== "untracked") referencedIds.add(id);
  for (const id of artifactByTask.keys()) if (id !== "untracked") referencedIds.add(id);
  for (const id of verificationByTask.keys()) if (id !== "untracked") referencedIds.add(id);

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
    const verifications = verificationByTask.get(id) || [];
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
      ),
      approvals: approvalByTask.get(id) || [],
      artifacts: artifactByTask.get(id) || [],
      verification: verifications.length ? verifications[verifications.length - 1] : null,
      status: task?.status ?? "queued",
      startedAt,
      updatedAt,
      completedAt,
      durationMs,
      isLegacy: id === "untracked",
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

  // Legacy / untracked entities (no task_id) land in a single turn.
  const untrackedCount =
    (messageByTask.get("untracked") || []).length +
    (stepByTask.get("untracked") || []).length +
    (approvalByTask.get("untracked") || []).length +
    (artifactByTask.get("untracked") || []).length +
    (verificationByTask.get("untracked") || []).length;

  if (untrackedCount > 0) {
    buildTurn("untracked", {
      id: "untracked",
      status: "completed",
    });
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

import { describe, expect, it } from "vitest";
import { projectConversationTurns } from "../project-turns";
import type { ActivityItem } from "../project-turns";
import type { Task } from "../contracts";
import type { Event } from "../store";

// §8.6 Change Set projection: workspace revisions are surfaced as compact
// per-turn change-set cards derived from revision + task_id + artifact + the
// artifact.updated event carrying revision_id. No new DB table.

const TASK_ID = "task_a";

function revisionEvent(seq: number, revisionId: string, data: Record<string, unknown>): Event {
  return {
    id: `ev_${seq}`,
    type: "artifact.updated",
    data,
    run_id: "run_1",
    task_id: TASK_ID,
    seq,
    ts: seq,
  };
}

describe("change-set projection", () => {
  it("extracts revision_id + changed_files from artifact.updated events", () => {
    const tasks: Task[] = [{ id: TASK_ID, task_id: TASK_ID, status: "completed" }];
    const events: Event[] = [
      revisionEvent(1, "rev_1", { data: { revision_id: "rev_1", path: "app/page.tsx", changed_files: ["app/page.tsx", "app/layout.tsx"], additions: 12, deletions: 3, summary: "2 file(s) changed" } }),
      revisionEvent(2, "rev_2", { data: { revision_id: "rev_2", source: "restore", changed_files: ["app/page.tsx"], additions: 5, deletions: 0, summary: "1 file(s) changed" } }),
    ];

    const turns = projectConversationTurns({
      tasks,
      messages: [],
      steps: [],
      approvals: [],
      artifacts: [],
      events,
    });

    expect(turns).toHaveLength(1);
    expect(turns[0].id).toBe(TASK_ID);
    const changeSets = turns[0].activityItems.filter((i) => i.type === "changeSet");
    expect(changeSets).toHaveLength(2);
    const [rev1, rev2] = changeSets as Extract<ActivityItem, { kind: "changeSet" }>[];
    expect(rev1).toMatchObject({ revisionId: "rev_1", source: "user", fileCount: 2, additions: 12, deletions: 3, summary: "2 file(s) changed", title: "Workspace updated" });
    expect(rev2).toMatchObject({ revisionId: "rev_2", source: "restore", fileCount: 1, additions: 5, deletions: 0 });
  });

  it("ignores artifact.updated events without revision_id", () => {
    const tasks: Task[] = [{ id: TASK_ID, task_id: TASK_ID, status: "completed" }];
    const events: Event[] = [
      revisionEvent(1, "rev_1", { data: { path: "app/page.tsx" } }),
    ];

    const turns = projectConversationTurns({
      tasks,
      messages: [],
      steps: [],
      approvals: [],
      artifacts: [],
      events,
    });
    expect(turns[0].activityItems.filter((i) => i.type === "changeSet")).toHaveLength(0);
  });

  it("keeps legacy/untracked events in a single turn", () => {
    const events: Event[] = [
      { id: "e1", type: "file.changed", data: { path: "app/x.ts" }, run_id: "r", ts: 1 },
    ];
    const turns = projectConversationTurns({
      tasks: [],
      messages: [],
      steps: [],
      approvals: [],
      artifacts: [],
      events,
    });
    expect(turns).toHaveLength(1);
    expect(turns[0].isLegacy).toBe(true);
  });

  it("stamps pass/fail verificationStatus from a revision-scoped verification.completed", () => {
    const tasks: Task[] = [{ id: TASK_ID, task_id: TASK_ID, status: "completed" }];
    const events: Event[] = [
      revisionEvent(1, "rev_1", { data: { revision_id: "rev_1", source: "user", changed_files: ["app/page.tsx"], additions: 1, deletions: 0 } }),
      { id: "ev_v", type: "verification.completed", data: { report_id: "rep_1", passed: false, revision_id: "rev_1" }, run_id: "run_1", task_id: TASK_ID, seq: 2, ts: 2 },
    ];

    const turns = projectConversationTurns({ tasks, messages: [], steps: [], approvals: [], artifacts: [], events });
    const changeSets = turns[0].activityItems.filter((i) => i.type === "changeSet") as Extract<ActivityItem, { kind: "changeSet" }>[];
    expect(changeSets).toHaveLength(1);
    expect(changeSets[0].verificationStatus).toBe("failed");
  });
});

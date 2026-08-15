import { describe, expect, it } from "vitest";
import { projectTurns } from "../project-turns";
import type { Task } from "../contracts";
import type { AgentStep, Approval, Artifact, Message } from "../store";

function task(id: string, status = "completed"): Task {
  return { id, task_id: id, status };
}

function msg(id: string, role: Message["role"], task_id: string): Message {
  return { id, public_id: id, role, content: "", task_id };
}

describe("projectTurns", () => {
  it("groups messages/steps/approvals/artifacts per task", () => {
    const tA = task("task_a");
    const tB = task("task_b");
    const messages: Message[] = [msg("m1", "user", "task_a"), msg("m2", "assistant", "task_a")];
    const steps: AgentStep[] = [
      { id: "s1", task_id: "task_a", title: "Read", status: "completed" },
      { id: "s2", task_id: "task_b", title: "Plan", status: "running" },
    ];
    const approvals: Approval[] = [
      { approval_id: "ap1", task_id: "task_a", tool: "generate_nextjs_app", args: {}, status: "pending" },
    ];
    const artifacts: Artifact[] = [
      { id: "ar1", task_id: "task_a", type: "nextjs_app" },
    ];

    const turns = projectTurns([tA, tB], messages, steps, approvals, artifacts);
    expect(turns).toHaveLength(2);

    const a = turns.find((t) => t.id === "task_a")!;
    expect(a.userMessage?.id).toBe("m1");
    expect(a.assistantMessages).toHaveLength(1);
    expect(a.activityItems.map((s) => s.id)).toEqual(["s1", "ap1"]);
    expect(a.approvals).toHaveLength(1);
    expect(a.artifacts).toHaveLength(1);

    const b = turns.find((t) => t.id === "task_b")!;
    expect(b.activityItems.map((s) => s.id)).toEqual(["s2"]);
  });

  it("collects untracked items into a single turn", () => {
    const messages: Message[] = [msg("m1", "user", "untracked")];
    const steps: AgentStep[] = [
      { id: "s1", title: "Old", status: "completed" },
    ];
    const turns = projectTurns([], messages, steps, [], []);
    expect(turns).toHaveLength(1);
    expect(turns[0].id).toBe("untracked");
    expect(turns[0].activityItems).toHaveLength(1);
  });

  it("does not drop a message whose task row has not surfaced yet (doc 24.6)", () => {
    // SSE race: a message.delta for task_x arrives before task.created.
    // projectTurns must still render a turn instead of silently discarding it.
    const messages: Message[] = [
      msg("m1", "user", "task_x"),
      msg("m2", "assistant", "task_x"),
    ];
    const turns = projectTurns([], messages, [], [], []);
    expect(turns.some((t) => t.id === "task_x")).toBe(true);
    const turn = turns.find((t) => t.id === "task_x")!;
    expect(turn.assistantMessages).toHaveLength(1);
    expect(turn.task).toMatchObject({ id: "task_x", status: "queued" });
  });
});

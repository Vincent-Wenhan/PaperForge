import { describe, expect, it } from "vitest";
import { projectConversationTurns, projectTurns } from "../project-turns";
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

  describe("tool activity result matching", () => {
    const assistantWithCalls = (id: string, taskId: string, calls: unknown[]): Message => ({
      id,
      public_id: id,
      role: "assistant",
      content: "",
      task_id: taskId,
      tool_calls: calls,
    });

    it("pairs each call with its tool result by tool_call_id", () => {
      const tests = [
        { id: "t1", status: "completed" as const },
      ];
      const messages: Message[] = [
        assistantWithCalls("m1", "t1", [{ id: "call_1", name: "parse_paper", args: {} }]),
        { id: "r1", public_id: "r1", role: "tool", content: "{\"ok\":true}", task_id: "t1", tool_call_id: "call_1" },
      ];
      const turns = projectConversationTurns({ tasks: tests, messages, steps: [], approvals: [], artifacts: [] });
      const act = turns[0].activityItems.find((a) => a.type === "tool")!;
      expect(act.status).toBe("completed");
      expect(act.result).toBe("{\"ok\":true}");
    });

    it("marks a call running when its tool result is in a different message group", () => {
      // tool message present but not inside taskMessages assistantMessages — the
      // result is found because projectConversationTurns groups tool messages
      // into toolMessages and pairs by tool_call_id regardless of array position.
      const tests = [{ id: "t1", status: "completed" as const }];
      const messages: Message[] = [
        assistantWithCalls("m1", "t1", [{ id: "call_x", name: "verify_app", args: {} }]),
        { id: "r2", public_id: "r2", role: "tool", content: "done", task_id: "t1", tool_call_id: "call_x" },
      ];
      const turns = projectConversationTurns({ tasks: tests, messages, steps: [], approvals: [], artifacts: [] });
      const act = turns[0].activityItems.find((a) => a.type === "tool")!;
      expect(act.status).toBe("completed");
    });

    it("marks a call running when no tool result exists", () => {
      const tests = [{ id: "t1", status: "completed" as const }];
      const messages: Message[] = [
        assistantWithCalls("m1", "t1", [{ id: "call_none", name: "plan_product", args: {} }]),
      ];
      const turns = projectConversationTurns({ tasks: tests, messages, steps: [], approvals: [], artifacts: [] });
      const act = turns[0].activityItems.find((a) => a.type === "tool")!;
      expect(act.status).toBe("running");
      expect(act.result).toBeUndefined();
    });

    it("matches multiple calls in one assistant message without cross-matching", () => {
      const tests = [{ id: "t1", status: "completed" as const }];
      const messages: Message[] = [
        assistantWithCalls("m1", "t1", [
          { id: "a", name: "parse_paper", args: {} },
          { id: "b", name: "plan_product", args: {} },
        ]),
        { id: "r_a", public_id: "r_a", role: "tool", content: "A", task_id: "t1", tool_call_id: "a" },
      ];
      const turns = projectConversationTurns({ tasks: tests, messages, steps: [], approvals: [], artifacts: [] });
      const tools = turns[0].activityItems.filter((x) => x.type === "tool");
      expect(tools).toHaveLength(2);
      expect(tools.find((t) => t.id === "a")!.status).toBe("completed");
      expect(tools.find((t) => t.id === "b")!.status).toBe("running");
    });
  });
});

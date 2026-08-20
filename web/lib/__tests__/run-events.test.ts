import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { flushMessageDeltas } from "../realtime/stream-buffer";
import { applyRunEvent, inferWorkbenchMode } from "../run-events";
import { useAppStore } from "../store";
import { isKnownRunEvent } from "../api";

beforeEach(() => {
  useAppStore.setState({
    currentRun: {
      id: "run_1",
      title: "Run",
      status: "running",
      created_at: "now",
      updated_at: "now",
    },
    messages: [],
    events: [],
    pendingApprovals: [],
    artifacts: [],
    tasks: [],
    sandbox: null,
    preview: null,
    lastSeq: 0,
    sessionError: null,
  } as any);
});

describe("run event reducer", () => {
  it("applies ordered events once and advances the cursor", () => {
    expect(
      applyRunEvent({
        version: 2,
        id: "evt_1",
        seq: 1,
        run_id: "run_1",
        type: "message.delta",
        ts: "now",
        payload: { message_id: "msg_1", delta: "Hello" },
      }),
    ).toBe("applied");
    // Deltas are batched per-frame; flush so the test observes the application.
    flushMessageDeltas();

    expect(
      applyRunEvent({
        version: 2,
        id: "evt_1",
        seq: 1,
        run_id: "run_1",
        type: "message.delta",
        ts: "now",
        payload: { message_id: "msg_1", delta: "duplicate" },
      }),
    ).toBe("duplicate");

    expect(useAppStore.getState().messages[0].content).toBe("Hello");
    expect(useAppStore.getState().lastSeq).toBe(1);
  });

  it("requests hydration when an event cursor has a gap", () => {
    useAppStore.getState().setLastSeq(2);
    const result = applyRunEvent({
      version: 2,
      id: "evt_4",
      seq: 4,
      run_id: "run_1",
      type: "run.status.changed",
      ts: "now",
      payload: { status: "done" },
    });

    expect(result).toBe("gap");
    expect(useAppStore.getState().currentRun?.status).toBe("running");
  });

  it("applies step lifecycle events into the steps list", () => {
    applyRunEvent({
      version: 2,
      id: "e1",
      seq: 1,
      run_id: "run_1",
      type: "step.started",
      ts: "now",
      payload: { step_id: "step_1", kind: "codegen", title: "Generating" },
    });
    applyRunEvent({
      version: 2,
      id: "e2",
      seq: 2,
      run_id: "run_1",
      type: "step.progress",
      ts: "now",
      payload: { step_id: "step_1", percent: 50 },
    });
    applyRunEvent({
      version: 2,
      id: "e3",
      seq: 3,
      run_id: "run_1",
      type: "step.completed",
      ts: "now",
      payload: { step_id: "step_1", summary: "done" },
    });

    const step = useAppStore.getState().steps[0];
    expect(step.id).toBe("step_1");
    expect(step.status).toBe("completed");
    expect(step.summary).toBe("done");
  });

  it("infers workbench mode from preview/artifact events, respecting pinned closed", () => {
    expect(inferWorkbenchMode("artifact.created", "closed", false)).toBe("peek");
    expect(inferWorkbenchMode("preview.ready", "peek", false)).toBe("open");
    expect(inferWorkbenchMode("preview.ready", "closed", true)).toBe("closed");
    expect(inferWorkbenchMode("message.delta", "open", false)).toBe("open");
  });

  it("ignores unknown future events without rehydrating (doc 23.7)", () => {
    useAppStore.setState({ lastSeq: 10 });
    const result = applyRunEvent({
      version: 2,
      id: "evt_11",
      seq: 11,
      run_id: "run_1",
      type: "future.event",
      ts: Date.now(),
      payload: {},
    });
    // Unknown future events collapse to the same "ignored" verdict as the
    // reducer's default branch, so the seq still advances without rehydration.
    expect(result).toBe("ignored");
    expect(useAppStore.getState().lastSeq).toBe(11);
  });

  it("detects a real sequence gap (doc 23.8)", () => {
    useAppStore.setState({ lastSeq: 10 });
    const result = applyRunEvent({
      version: 2,
      id: "evt_12",
      seq: 12,
      run_id: "run_1",
      type: "message.delta",
      ts: Date.now(),
      payload: { message_id: "msg_1", delta: "x" },
    });
    expect(result).toBe("gap");
  });

  it("handles task.created before message deltas (SSE ordering race)", () => {
    applyRunEvent({
      version: 2,
      id: "e1",
      seq: 1,
      run_id: "run_1",
      type: "task.created",
      ts: "now",
      payload: { task: { id: "task_alpha", run_id: "run_1", title: "Alpha", status: "queued", phase: "init" } },
    });
    // A delta references the task; the placeholder message must carry task_id.
    applyRunEvent({
      version: 2,
      id: "e2",
      seq: 2,
      run_id: "run_1",
      type: "message.delta",
      ts: "now",
      payload: { message_id: "msg_a", delta: "hi", task_id: "task_alpha" },
    });
    flushMessageDeltas();

    const tasks = useAppStore.getState().tasks;
    expect(tasks.some((t) => t.id === "task_alpha")).toBe(true);
    const msg = useAppStore.getState().messages.find((m) => m.id === "msg_a");
    expect(msg?.task_id).toBe("task_alpha");
  });

  it("creates a synthetic task for deltas referencing an unknown task", () => {
    applyRunEvent({
      version: 2,
      id: "e1",
      seq: 1,
      run_id: "run_1",
      type: "message.delta",
      ts: "now",
      payload: { message_id: "msg_b", delta: "hello", task_id: "task_beta" },
    });
    flushMessageDeltas();
    const tasks = useAppStore.getState().tasks;
    expect(tasks.some((t) => t.id === "task_beta")).toBe(true);
  });

  it("routes task.updated and task.completed into the task list", () => {
    applyRunEvent({
      version: 2,
      id: "e1",
      seq: 1,
      run_id: "run_1",
      type: "task.updated",
      ts: "now",
      payload: { task: { id: "task_g", run_id: "run_1", status: "running", phase: "init" } },
    });
    applyRunEvent({
      version: 2,
      id: "e2",
      seq: 2,
      run_id: "run_1",
      type: "task.completed",
      ts: "now",
      payload: { task: { id: "task_g", run_id: "run_1", status: "completed" } },
    });

    const task = useAppStore.getState().tasks.find((t) => t.id === "task_g");
    expect(task?.status).toBe("completed");
  });

  it("streams build log deltas onto the step detail (doc 19.3)", () => {
    applyRunEvent({
      version: 2,
      id: "e1",
      seq: 1,
      run_id: "run_1",
      type: "step.started",
      ts: "now",
      payload: { step_id: "step_b", kind: "build", title: "Building" },
    });
    applyRunEvent({
      version: 2,
      id: "e2",
      seq: 2,
      run_id: "run_1",
      type: "build.log.delta",
      ts: "now",
      payload: { step_id: "step_b", text: "Compiled successfully." },
    });
    applyRunEvent({
      version: 2,
      id: "e3",
      seq: 3,
      run_id: "run_1",
      type: "build.log.delta",
      ts: "now",
      payload: { step_id: "step_b", text: "next build" },
    });

    const step = useAppStore.getState().steps.find((s) => s.id === "step_b");
    expect(step?.detail).toBe("Compiled successfully.next build");
    expect(step?.status).toBe("running");
  });

  it("narrows known versus unknown events via the type guard", () => {
    expect(isKnownRunEvent({ type: "message.delta" } as any)).toBe(true);
    expect(isKnownRunEvent({ type: "task.created" } as any)).toBe(true);
    expect(isKnownRunEvent({ type: "future.event" } as any)).toBe(false);
    expect(isKnownRunEvent({ type: "approval.requested" } as any)).toBe(true);
    expect(isKnownRunEvent({ type: "totally.unknown" } as any)).toBe(false);
  });

  it("routes unknown events only into the debug buffer, never main state", () => {
    useAppStore.setState({ tasks: [], steps: [], messages: [], lastSeq: 5 });
    const result = applyRunEvent({
      version: 2,
      id: "evt_unknown",
      seq: 6,
      run_id: "run_1",
      type: "brand.new.event",
      ts: Date.now(),
      payload: { some: "payload", task_id: "task_ghost" },
    });

    // Cursor advances and a debug event is buffered, but no task/message/step
    // and no workbench change happen for an event the client doesn't know.
    expect(result).toBe("ignored");
    expect(useAppStore.getState().lastSeq).toBe(6);
    expect(useAppStore.getState().events.some((e) => e.type === "brand.new.event")).toBe(true);
    expect(useAppStore.getState().tasks.some((t) => t.id === "task_ghost")).toBe(false);
    expect(useAppStore.getState().messages.length).toBe(0);
    expect(useAppStore.getState().steps.length).toBe(0);
  });

  it("persists a top-level task_id onto the stored event when payload has none", () => {
    useAppStore.setState({ lastSeq: 0 });
    applyRunEvent({
      version: 2,
      id: "evt_top",
      seq: 1,
      run_id: "run_1",
      task_id: "task_alpha",
      type: "file.changed",
      ts: Date.now(),
      payload: { path: "app/page.tsx" },
    });
    const evt = useAppStore.getState().events.find((e) => e.id === "evt_top");
    expect(evt?.task_id).toBe("task_alpha");
    expect(evt?.data.task_id).toBeUndefined();
  });

  it("falls back to payload task_id/taskId for the stored event", () => {
    useAppStore.setState({ lastSeq: 0 });
    applyRunEvent({
      version: 2,
      id: "evt_taskid",
      seq: 1,
      run_id: "run_1",
      type: "file.changed",
      ts: Date.now(),
      payload: { path: "a.ts", taskId: "task_beta" },
    });
    const evt = useAppStore.getState().events.find((e) => e.id === "evt_taskid");
    expect(evt?.task_id).toBe("task_beta");
  });

  it("records top-level task_id in the unknown-event debug buffer", () => {
    useAppStore.setState({ lastSeq: 5 });
    applyRunEvent({
      version: 2,
      id: "evt_unknown_top",
      seq: 6,
      run_id: "run_1",
      task_id: "task_gamma",
      type: "future.thing",
      ts: Date.now(),
      payload: {},
    });
    const evt = useAppStore.getState().events.find((e) => e.id === "evt_unknown_top");
    expect(evt?.task_id).toBe("task_gamma");
  });

  it("opens the changes workbench tab on file.changed", () => {
    useAppStore.setState({ lastSeq: 0, workbenchRequest: null });
    applyRunEvent({
      version: 2,
      id: "evt_fc",
      seq: 1,
      run_id: "run_1",
      type: "file.changed",
      ts: Date.now(),
      payload: { path: "app/page.tsx" },
    });
    const req = useAppStore.getState().workbenchRequest;
    expect(req?.target).toEqual({ tab: "changes", filePath: "app/page.tsx" });
  });

  it("opens the tests workbench tab on verification.completed", () => {
    useAppStore.setState({ lastSeq: 0, workbenchRequest: null });
    applyRunEvent({
      version: 2,
      id: "evt_vc",
      seq: 1,
      run_id: "run_1",
      type: "verification.completed",
      ts: Date.now(),
      payload: { report_id: "rep_1", passed: true },
    });
    expect(useAppStore.getState().workbenchRequest?.target).toEqual({ tab: "tests" });
  });

  it("drives verification artifact running→passed via artifact.created→updated", () => {
    useAppStore.setState({ lastSeq: 0, artifacts: [] });
    applyRunEvent({
      version: 2,
      id: "evt_ac",
      seq: 1,
      run_id: "run_1",
      task_id: "task_v",
      type: "artifact.created",
      ts: Date.now(),
      payload: {
        artifact_id: "rep_1",
        type: "verification_report",
        path: "x/rep_1.json",
        data: { kind: "incremental", revision_id: "rev_1", status: "running", checks: [] },
      },
    });
    // artifact.created carries the full running snapshot, so TestsTab renders
    // "Running" before any artifact.updated arrives.
    const created = useAppStore.getState().artifacts.find((a) => a.id === "rep_1");
    expect(created).toBeTruthy();
    expect(created?.task_id).toBe("task_v");
    expect(created?.data).toMatchObject({ kind: "incremental", status: "running" });

    applyRunEvent({
      version: 2,
      id: "evt_au",
      seq: 2,
      run_id: "run_1",
      task_id: "task_v",
      type: "artifact.updated",
      ts: Date.now(),
      payload: {
        artifact_id: "rep_1",
        data: {
          kind: "incremental",
          revision_id: "rev_1",
          status: "passed",
          passed: true,
          checks: [{ id: "typecheck", label: "Type check", status: "passed", detail: "No type errors" }],
          duration: 1.23,
        },
      },
    });
    const updated = useAppStore.getState().artifacts.find((a) => a.id === "rep_1");
    expect(updated?.data).toMatchObject({ status: "passed", passed: true, revision_id: "rev_1" });
    expect(updated?.task_id).toBe("task_v");
  });

  it("infers peek mode for file.created and verification.completed events", () => {
    expect(inferWorkbenchMode("file.created", "closed", false)).toBe("peek");
    expect(inferWorkbenchMode("verification.completed", "closed", false)).toBe("peek");
  });
});

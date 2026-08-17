import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { getRunState, instances } = vi.hoisted(() => ({
  getRunState: vi.fn(),
  instances: [] as Array<{
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    onConnectionState: ReturnType<typeof vi.fn>;
    onMessage: ReturnType<typeof vi.fn>;
  }>,
}));

vi.mock("../api", () => ({
  api: {
    getRunState,
  },
  ApiError: class ApiError extends Error {
    status = 0;
    userMessage = "";
  },
  SSEClient: class {
    connect = vi.fn();
    disconnect = vi.fn();
    onMessage = vi.fn();
    onConnectionState = vi.fn();
    constructor() {
      instances.push(this);
    }
  },
}));

import { useRunSession } from "../useRunSession";
import { useAppStore } from "../store";

beforeEach(() => {
  instances.length = 0;
  getRunState.mockReset();
  getRunState.mockResolvedValue({
    run: {
      id: "run_1",
      title: "Run",
      status: "active",
      created_at: "now",
      updated_at: "now",
    },
    messages: [],
    artifacts: [],
    sandbox: null,
    pending_approvals: [],
    approvals: [],
    tasks: [],
    event_cursor: 8,
  });
  useAppStore.setState({ currentRun: null, lastSeq: 0, sessionError: null } as any);
});

describe("run session", () => {
  it("hydrates once for a run id and connects from the durable cursor", async () => {
    const { rerender } = renderHook(({ runId }) => useRunSession(runId), {
      initialProps: { runId: "run_1" },
    });

    await waitFor(() => expect(getRunState).toHaveBeenCalledTimes(1));
    expect(instances).toHaveLength(1);
    expect(instances[0].connect).toHaveBeenCalledWith("run_1", 8);

    rerender({ runId: "run_1" });
    await act(async () => {});
    expect(getRunState).toHaveBeenCalledTimes(1);
  });

  it("signals offline on unmount and reconnects via EventSource resume", async () => {
    const { unmount } = renderHook(({ runId }) => useRunSession(runId), {
      initialProps: { runId: "run_1" },
    });
    await waitFor(() => expect(getRunState).toHaveBeenCalledTimes(1));
    expect(instances).toHaveLength(1);

    const sse = instances[0];
    // The hook registers the real connection-state callback once.
    const stateHandler = vi.mocked(sse.onConnectionState).mock.calls[0][0];
    expect(typeof stateHandler).toBe("function");

    // Report a transient reconnect without any manual timer.
    stateHandler("reconnecting");
    expect(useAppStore.getState().connection).toBe("reconnecting");

    // Leaving the run tears down the stream and marks the header offline.
    unmount();
    expect(useAppStore.getState().connection).toBe("offline");
    expect(sse.disconnect).toHaveBeenCalled();
  });

  it("hydrates durable events into the store for Activity recovery", async () => {
    getRunState.mockResolvedValue({
      run: { id: "run_1", title: "Run", status: "active", created_at: "now", updated_at: "now" },
      messages: [],
      artifacts: [],
      sandbox: null,
      pending_approvals: [],
      approvals: [],
      tasks: [{ id: "task_1", task_id: "task_1", status: "completed" }],
      event_cursor: 3,
      events: [
        { id: "evt_1", seq: 1, run_id: "run_1", task_id: "task_1", type: "file.changed", ts: 1786483200, data: { path: "app/x.tsx" } },
        { id: "evt_2", seq: 2, run_id: "run_1", task_id: "task_1", type: "preview.ready", ts: 1786483201, data: { preview_url: "http://x" } },
      ],
    });

    renderHook(() => useRunSession("run_1"));
    await waitFor(() => expect(getRunState).toHaveBeenCalledTimes(1));
    const events = useAppStore.getState().events;
    expect(events).toHaveLength(2);
    expect(events[0].task_id).toBe("task_1");
    // Cursor still advanced from event_cursor, not from the event count.
    expect(useAppStore.getState().lastSeq).toBe(3);
  });
});

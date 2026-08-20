import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";

import { applyRunEvent } from "@/lib/run-events";
import { useAppStore } from "@/lib/store";
import { TestsTab } from "../workbench/TestsTab";

// Realtime TestsTab contract: applyRunEvent(artifact.created) renders "Running"
// immediately; applyRunEvent(artifact.updated) then flips the same tab to
// Passed/Failed with its checks/output, all without a reload.
beforeEach(() => {
  useAppStore.setState({
    currentRun: { id: "run_1", title: "Run", status: "running", created_at: "now", updated_at: "now" },
    artifacts: [],
    lastSeq: 0,
    workbenchMode: "closed",
  } as any);
});

function applyCreated(status: "running") {
  applyRunEvent({
    version: 2,
    id: "evt_ac",
    seq: 1,
    run_id: "run_1",
    type: "artifact.created",
    ts: Date.now(),
    payload: {
      artifact_id: "rep_1",
      type: "verification_report",
      path: "x/rep_1.json",
      data: { kind: "incremental", revision_id: "rev_1", status, checks: [] },
    },
  } as any);
}

describe("TestsTab realtime", () => {
  it("shows Running after artifact.created, then Passed with checks after artifact.updated", () => {
    applyCreated("running");
    const { rerender } = render(
      <TestsTab artifacts={useAppStore.getState().artifacts} />,
    );

    expect(screen.getByText("Running")).toBeInTheDocument();
    expect(screen.getByText(/Incremental check/)).toBeInTheDocument();

    // artifact.updated flips the same artifact to passed, with checks/output.
    applyRunEvent({
      version: 2,
      id: "evt_au",
      seq: 2,
      run_id: "run_1",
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
          stdout: "",
          stderr: "",
          duration: 0.5,
        },
      },
    } as any);

    rerender(<TestsTab artifacts={useAppStore.getState().artifacts} />);

    expect(screen.getByText("Passed")).toBeInTheDocument();
    expect(screen.getByText("Type check")).toBeInTheDocument();
    expect(screen.getByText("No type errors")).toBeInTheDocument();
  });

  it("shows Failed and the type-error output on artifact.updated failure", () => {
    applyCreated("running");
    const { rerender } = render(
      <TestsTab artifacts={useAppStore.getState().artifacts} />,
    );
    expect(screen.getByText("Running")).toBeInTheDocument();

    applyRunEvent({
      version: 2,
      id: "evt_au",
      seq: 2,
      run_id: "run_1",
      type: "artifact.updated",
      ts: Date.now(),
      payload: {
        artifact_id: "rep_1",
        data: {
          kind: "incremental",
          revision_id: "rev_1",
          status: "failed",
          passed: false,
          checks: [{ id: "typecheck", label: "Type check", status: "failed", detail: "1 type error(s)" }],
          stdout: "app/page.tsx(1,14): error TS2322: Type 'string' is not assignable to type 'number'.\n",
          stderr: "",
          duration: 0.5,
        },
      },
    } as any);

    rerender(<TestsTab artifacts={useAppStore.getState().artifacts} />);

    expect(screen.getByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("1 type error(s)")).toBeInTheDocument();
    // The output block renders the captured stdout.
    expect(screen.getByText(/error TS2322/)).toBeInTheDocument();
  });
});

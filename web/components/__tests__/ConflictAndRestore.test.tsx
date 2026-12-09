import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

const writeAppFileMock = vi.fn();
const readAppFileMock = vi.fn();
const listAppRevisionsMock = vi.fn();
const listAppTreeMock = vi.fn();
const runAppChecksMock = vi.fn();
const restoreAppRevisionMock = vi.fn();
const getAppRevisionDiffMock = vi.fn();

vi.mock("@/lib/api", () => ({
  api: {
    listAppTree: (...args: unknown[]) => listAppTreeMock(...args),
    readAppFile: (...args: unknown[]) => readAppFileMock(...args),
    writeAppFile: (...args: unknown[]) => writeAppFileMock(...args),
    listAppRevisions: (...args: unknown[]) => listAppRevisionsMock(...args),
    runAppChecks: (...args: unknown[]) => runAppChecksMock(...args),
    restoreAppRevision: (...args: unknown[]) => restoreAppRevisionMock(...args),
    getAppRevisionDiff: (...args: unknown[]) => getAppRevisionDiffMock(...args),
    getFileTree: vi.fn(),
    readFile: vi.fn(),
    writeFile: vi.fn(),
    restartSandbox: vi.fn(),
    stopSandbox: vi.fn(),
    getPreviewUrl: (id: string) => "/preview/" + id,
  },
  ApiError: class MockApiError extends Error {
    status: number;
    code?: string;
    detail: unknown;
    payload?: unknown;
    constructor(status: number, detail?: unknown, code?: string, payload?: unknown) {
      super(typeof detail === "string" ? detail : "err");
      this.status = status;
      this.detail = detail;
      this.code = code;
      this.payload = payload;
    }
  },
}));

vi.mock("../workbench/MonacoSurface", () => ({
  default: () => <div data-testid="monaco-editor">editor</div>,
  loader: { config: () => {} },
}));

import { PreviewPanel } from "../PreviewPanel";
import { ConflictDialog } from "../workbench/ConflictDialog";
import { TestsTab } from "../workbench/TestsTab";
import { ChangesList } from "../workbench/ChangesList";
import { useAppStore } from "@/lib/store";
import { api, ApiError } from "@/lib/api";

beforeEach(() => {
  vi.clearAllMocks();
  listAppTreeMock.mockResolvedValue({ tree: [{ path: "app/page.tsx", type: "file", size: 10 }] });
  listAppRevisionsMock.mockResolvedValue({ revisions: [{ id: "rev_1", source: "user" }] });
  readAppFileMock.mockResolvedValue({ path: "app/page.tsx", content: "server content", current_revision_id: "rev_1" });
  writeAppFileMock.mockResolvedValue({ saved: true, revision_id: "rev_2" });
  runAppChecksMock.mockResolvedValue({});
  restoreAppRevisionMock.mockResolvedValue({ restored: true, current_revision_id: "rev_3" });
  getAppRevisionDiffMock.mockResolvedValue({ files: [] });
  useAppStore.setState({
    currentRun: { id: "run_1", title: "Run", status: "active", created_at: "now", updated_at: "now" },
    sandbox: null,
    artifacts: [{ id: "app_1", type: "nextjs_app", run_id: "run_1" }],
    activeTab: "preview",
  } as any);
});

describe("ConflictDialog", () => {
  it("renders three actions with accessible names", () => {
    render(
      <ConflictDialog
        conflict={{ path: "app/page.tsx", currentRevisionId: "rev_2", baseRevisionId: "rev_1" }}
        onViewDiff={() => {}}
        onReload={() => {}}
        onForce={() => {}}
        onDismiss={() => {}}
      />,
    );
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看差异" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "使用我的版本" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重新载入" })).toBeInTheDocument();
  });

  it("calls onDismiss on Escape", async () => {
    const onDismiss = vi.fn();
    render(
      <ConflictDialog
        conflict={{ path: "app/page.tsx", currentRevisionId: "rev_2", baseRevisionId: "rev_1" }}
        onViewDiff={() => {}}
        onReload={() => {}}
        onForce={() => {}}
        onDismiss={onDismiss}
      />,
    );
    await userEvent.keyboard("{Escape}");
    expect(onDismiss).toHaveBeenCalled();
  });
});

describe("save conflict", () => {
  it("preserves local content and shows conflict dialog on 409", async () => {
    writeAppFileMock.mockRejectedValue(
      new ApiError(409, "conflict", "workspace_revision_conflict", {
        detail: { current_revision_id: "rev_2", base_revision_id: "rev_1" },
      }),
    );
    render(<PreviewPanel />);
    // open code tab, wait for file tree
    await userEvent.click(screen.getByRole("tab", { name: "Code" }));
    await waitFor(() => expect(screen.getByText("page.tsx")).toBeInTheDocument());
    await userEvent.click(screen.getByText("page.tsx"));
    await waitFor(() => expect(screen.getByTestId("monaco-editor")).toBeInTheDocument());

    // trigger save via ctrl+s at window level (CodeEditor keyboard listener)
    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    });

    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    expect(screen.getByRole("button", { name: "使用我的版本" })).toBeInTheDocument();
  });

  it("force save only happens on explicit 'use my version' click", async () => {
    writeAppFileMock.mockRejectedValueOnce(
      new ApiError(409, "conflict", "workspace_revision_conflict", {
        detail: { current_revision_id: "rev_2", base_revision_id: "rev_1" },
      }),
    );
    writeAppFileMock.mockResolvedValueOnce({ saved: true, revision_id: "rev_3" });
    render(<PreviewPanel />);
    await userEvent.click(screen.getByRole("tab", { name: "Code" }));
    await waitFor(() => expect(screen.getByText("page.tsx")).toBeInTheDocument());
    await userEvent.click(screen.getByText("page.tsx"));
    await waitFor(() => expect(screen.getByTestId("monaco-editor")).toBeInTheDocument());

    await act(async () => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "s", ctrlKey: true }));
    });
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());

    // Before clicking, no force=true call should have been made.
    expect(writeAppFileMock.mock.calls.some((c) => (c as any[])[5] === true)).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: "使用我的版本" }));
    await waitFor(() => expect(writeAppFileMock.mock.calls.some((c) => (c as any[])[5] === true)).toBe(true));
  });
});

describe("TestsTab", () => {
  it("shows incremental result when verification_report has kind incremental", () => {
    render(
      <TestsTab
        artifacts={[
          {
            id: "verif_1",
            type: "verification_report",
            data: {
              kind: "incremental",
              revision_id: "rev_2",
              status: "passed",
              passed: true,
              checks: [{ id: "typecheck", label: "Type check", status: "passed", detail: "No type errors" }],
              stdout: "",
              stderr: "",
              started_at: null,
              completed_at: null,
              exit_code: null,
              duration: 0.5,
            },
          },
        ]}
      />,
    );
    expect(screen.getByText(/Incremental check/)).toBeInTheDocument();
    expect(screen.getByText("Passed")).toBeInTheDocument();
  });

  it("renders timeout status", () => {
    render(
      <TestsTab
        artifacts={[
          {
            id: "verif_1",
            type: "verification_report",
            data: {
              kind: "incremental",
              revision_id: null,
              status: "timeout",
              passed: false,
              checks: [{ id: "typecheck", label: "Type check", status: "failed", detail: "Type check timed out or errored" }],
              stdout: "",
              stderr: "timeout",
              started_at: null,
              completed_at: null,
              exit_code: -1,
              duration: 120,
            },
          },
        ]}
      />,
    );
    expect(screen.getByText("Timed out")).toBeInTheDocument();
  });
});

describe("ChangesList", () => {
  it("shows empty state when no revisions", async () => {
    listAppRevisionsMock.mockResolvedValue({ revisions: [] });
    render(<ChangesList appArtifactId="app_1" runId="run_1" />);
    expect(await screen.findByText("No changes yet")).toBeInTheDocument();
  });

  it("shows restore checkpoint with dirty confirm when a dirty tab exists", async () => {
    listAppRevisionsMock.mockResolvedValue({
      revisions: [{ id: "rev_1", source: "user", changed_files: ["app/page.tsx"], created_at: "t" }],
    });
    getAppRevisionDiffMock.mockResolvedValue({
      files: [{ path: "app/page.tsx", status: "modified", additions: 2, deletions: 1, patch: "@@" }],
    });
    render(<ChangesList appArtifactId="app_1" runId="run_1" onRestore={async () => {}} onSelectRevision={() => {}} />);
    await waitFor(() => expect(screen.getByText("user revision")).toBeInTheDocument());
    await userEvent.click(screen.getByText("user revision"));
    await waitFor(() => expect(screen.getByText("Restore checkpoint")).toBeInTheDocument());
    await userEvent.click(screen.getByText("Restore checkpoint"));
    // dirty confirm appears (no window.confirm)
    expect(screen.getByText(/discard unsaved/i)).toBeInTheDocument();
  });

  it("one restore click performs one restore POST and reloads revisions on success", async () => {
    listAppRevisionsMock.mockResolvedValue({
      revisions: [{ id: "rev_1", source: "user", changed_files: ["app/page.tsx"], created_at: "t" }],
    });
    getAppRevisionDiffMock.mockResolvedValue({
      files: [{ path: "app/page.tsx", status: "modified", additions: 2, deletions: 1, patch: "@@" }],
    });
    const onRestore = vi.fn().mockResolvedValue(undefined);
    render(
      <ChangesList
        appArtifactId="app_1"
        runId="run_1"
        onRestore={onRestore}
        onSelectRevision={() => {}}
      />,
    );
    await waitFor(() => expect(screen.getByText("user revision")).toBeInTheDocument());
    await userEvent.click(screen.getByText("user revision"));
    await waitFor(() => expect(screen.getByText("Restore checkpoint")).toBeInTheDocument());
    await userEvent.click(screen.getByText("Restore checkpoint"));
    await userEvent.click(screen.getByText("Restore"));

    await waitFor(() => expect(onRestore).toHaveBeenCalledTimes(1));
    // The revision list reloaded after the restore resolved.
    expect(listAppRevisionsMock).toHaveBeenCalledTimes(2);
  });

  it("a failed restore does not reload or close the confirm", async () => {
    listAppRevisionsMock.mockResolvedValue({
      revisions: [{ id: "rev_1", source: "user", changed_files: ["app/page.tsx"], created_at: "t" }],
    });
    getAppRevisionDiffMock.mockResolvedValue({ files: [] });
    const onRestore = vi.fn().mockRejectedValue(new Error("boom"));
    render(
      <ChangesList
        appArtifactId="app_1"
        runId="run_1"
        onRestore={onRestore}
        onSelectRevision={() => {}}
      />,
    );
    await waitFor(() => expect(screen.getByText("user revision")).toBeInTheDocument());
    await userEvent.click(screen.getByText("user revision"));
    await waitFor(() => expect(screen.getByText("Restore checkpoint")).toBeInTheDocument());
    await userEvent.click(screen.getByText("Restore checkpoint"));
    await userEvent.click(screen.getByText("Restore"));

    await waitFor(() => expect(onRestore).toHaveBeenCalledTimes(1));
    // No reload beyond the initial load, and the dirty confirm is still present.
    expect(listAppRevisionsMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/discard unsaved/i)).toBeInTheDocument();
  });
});

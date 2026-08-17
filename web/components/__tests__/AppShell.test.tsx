import { describe, it, expect, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { AppShell } from "../shell/AppShell";
import { useAppStore } from "@/lib/store";

beforeEach(() => {
  useAppStore.setState({
    workbenchMode: "closed",
    sidebarCollapsed: false,
  });
});

describe("AppShell layout", () => {
  it("renders conversation without workbench when closed", () => {
    render(
      <AppShell
        sidebar={<div>Sidebar</div>}
        conversation={<div>Conversation</div>}
        workbench={<div>Workbench</div>}
      />,
    );
    expect(screen.getByText("Conversation")).toBeInTheDocument();
    expect(screen.queryByText("Workbench")).not.toBeInTheDocument();
  });

  it("renders workbench side-by-side when open", () => {
    useAppStore.setState({ workbenchMode: "open" });
    render(
      <AppShell
        sidebar={<div>Sidebar</div>}
        conversation={<div>Conversation</div>}
        workbench={<div>Workbench</div>}
      />,
    );
    expect(screen.getByText("Conversation")).toBeInTheDocument();
    expect(screen.getByText("Workbench")).toBeInTheDocument();
  });
});

describe("sidebar collapse state", () => {
  it("toggles sidebarCollapsed", () => {
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
    useAppStore.getState().toggleSidebar();
    expect(useAppStore.getState().sidebarCollapsed).toBe(true);
    useAppStore.getState().toggleSidebar();
    expect(useAppStore.getState().sidebarCollapsed).toBe(false);
  });
});

describe("workbench mode state", () => {
  it("moves closed -> peek -> open -> closed", () => {
    const st = () => useAppStore.getState().workbenchMode;
    expect(st()).toBe("closed");
    useAppStore.getState().setWorkbenchMode("peek");
    expect(st()).toBe("peek");
    useAppStore.getState().setWorkbenchMode("open");
    expect(st()).toBe("open");
    useAppStore.getState().setWorkbenchMode("closed");
    expect(st()).toBe("closed");
  });
});

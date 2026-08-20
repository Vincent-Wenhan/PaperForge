import { describe, expect, it, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { DeleteDialog, ArchiveDialog } from "../dialogs/RunActionDialogs";
import { RenameDialog } from "../dialogs/RenameDialog";

describe("run action dialogs", () => {
  it("DeleteDialog renders and confirms", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<DeleteDialog open onCancel={onCancel} onConfirm={onConfirm} />);
    expect(screen.getByRole("dialog", { name: "Delete session" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(onConfirm).toHaveBeenCalled();
  });

  it("ArchiveDialog renders and cancels", () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(<ArchiveDialog open onCancel={onCancel} onConfirm={onConfirm} />);
    expect(screen.getByRole("dialog", { name: "Archive session" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onCancel).toHaveBeenCalled();
  });

  it("RenameDialog commits trimmed title on Enter", () => {
    const onConfirm = vi.fn();
    render(<RenameDialog open initialTitle="Old" onCancel={vi.fn()} onConfirm={onConfirm} />);
    const input = screen.getByLabelText("Session name") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "New name" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onConfirm).toHaveBeenCalledWith("New name");
  });

  it("RenameDialog disallows empty title", () => {
    const onConfirm = vi.fn();
    render(<RenameDialog open initialTitle="" onCancel={vi.fn()} onConfirm={onConfirm} />);
    const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
  });
});

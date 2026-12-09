import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { FileActions } from "../workbench/FileActions";

afterEach(() => vi.restoreAllMocks());

async function openActions() {
  const onChanged = vi.fn().mockResolvedValue(undefined);
  render(<FileActions appId="app" runId="run" activePath="page.ts" tabs={[]} onChanged={onChanged} />);
  await userEvent.click(screen.getByRole("button", { name: "Manage files" }));
  return { dialog: within(screen.getByRole("dialog")), onChanged };
}

it("renames the selected file through its form", async () => {
  const rename = vi.spyOn(api, "renameAppEntry").mockResolvedValue({ path: "src/new.ts", renamed: true });
  const { dialog, onChanged } = await openActions();
  await userEvent.selectOptions(dialog.getByLabelText("Action"), "rename");
  expect(dialog.getByLabelText("Workspace path")).toHaveValue("page.ts");
  await userEvent.type(dialog.getByLabelText("New path"), "src/new.ts");
  await userEvent.click(dialog.getByRole("button", { name: "Rename or move" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledWith("page.ts", "src/new.ts"));
  expect(rename).toHaveBeenCalledWith("app", "page.ts", "src/new.ts", "run");
});

it("closes without deleting when dismissed", async () => {
  const remove = vi.spyOn(api, "deleteAppEntry");
  const { dialog } = await openActions();
  await userEvent.selectOptions(dialog.getByLabelText("Action"), "delete");
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(remove).not.toHaveBeenCalled();
});

it("keeps the failed operation available to retry", async () => {
  vi.spyOn(api, "deleteAppEntry").mockRejectedValueOnce(new Error("Workspace offline"))
    .mockResolvedValueOnce({ path: "page.ts", deleted: true });
  const { dialog, onChanged } = await openActions();
  await userEvent.selectOptions(dialog.getByLabelText("Action"), "delete");
  await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
  expect(await dialog.findByRole("alert")).toHaveTextContent("Workspace offline");
  await userEvent.click(dialog.getByRole("button", { name: "Delete" }));
  await waitFor(() => expect(onChanged).toHaveBeenCalledWith("page.ts", undefined));
});

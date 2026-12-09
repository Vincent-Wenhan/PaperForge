import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { api } from "@/lib/api";
import { useEditorTabs } from "../workbench/useEditorTabs";

it("keeps edits made while saving and uses the acknowledged revision for the next save", async () => {
  vi.spyOn(api, "readAppFile").mockResolvedValue({ path: "page.ts", content: "original", current_revision_id: "r1" });
  let finish!: (value: { path: string; saved: boolean; revision_id: string }) => void;
  const write = vi.spyOn(api, "writeAppFile").mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValue({ path: "page.ts", saved: true, revision_id: "r3" });
  const { result } = renderHook(() => useEditorTabs("app", "run", null));
  await act(() => result.current.openFile("page.ts"));
  act(() => result.current.updateTabContent("page.ts", "first draft"));
  let pending: Promise<unknown>;
  act(() => { pending = result.current.saveFile("page.ts"); });
  act(() => result.current.updateTabContent("page.ts", "second draft"));
  await act(async () => {
    finish({ path: "page.ts", saved: true, revision_id: "r2" });
    await pending;
  });
  expect(result.current.tabs[0]).toMatchObject({ content: "second draft", dirty: true, baseRevisionId: "r2" });
  await act(async () => { await result.current.saveFile("page.ts"); });
  expect(write).toHaveBeenLastCalledWith("app", "page.ts", "second draft", "run", "r2", false);
  expect(result.current.tabs[0].dirty).toBe(false);
  vi.restoreAllMocks();
});

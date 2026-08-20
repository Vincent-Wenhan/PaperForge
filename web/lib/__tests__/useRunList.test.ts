import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { useRunList } from "../useRunList";

function mockListResponse(items: any[], opts: { has_more?: boolean; next_cursor?: string | null } = {}) {
  return {
    items,
    has_more: opts.has_more ?? false,
    next_cursor: opts.next_cursor ?? null,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
});

describe("useRunList", () => {
  it("loads the first page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify(mockListResponse([{ id: "r1", title: "A" }])), { status: 200 }),
      ),
    );
    const { result } = renderHook(() => useRunList({}));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    expect(result.current.items[0].id).toBe("r1");
    expect(result.current.hasMore).toBe(false);
  });

  it("loads more appends and stops when hasMore false", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify(mockListResponse([{ id: "r1" }], { has_more: true, next_cursor: "c1" })),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify(mockListResponse([{ id: "r2" }], { has_more: false })), { status: 200 }),
      );
    vi.stubGlobal("fetch", fetchMock);
    const { result } = renderHook(() => useRunList({}));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    await act(() => result.current.loadMore());
    await waitFor(() => expect(result.current.items).toHaveLength(2));
    expect(result.current.hasMore).toBe(false);
  });

  it("sends search and status params", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(mockListResponse([])), { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);
    renderHook(() => useRunList({ q: "alpha", status: "failed" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const url = fetchMock.mock.calls[0][0] as string;
    expect(url).toContain("q=alpha");
    expect(url).toContain("status=failed");
  });
});

describe("productStatusLabel", () => {
  it("maps projected states", async () => {
    const { productStatusLabel } = await import("../presentation");
    expect(productStatusLabel("working")).toBe("Working");
    expect(productStatusLabel("waiting_for_you")).toBe("Needs your input");
    expect(productStatusLabel("failed")).toBe("Failed");
    expect(productStatusLabel("preview_ready")).toBe("Preview ready");
    expect(productStatusLabel(null)).toBe("Ready");
  });
});

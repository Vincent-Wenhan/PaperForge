import { expect, test } from "@playwright/test";

// PR-2 / PR-3 acceptance: responsive layout and turn parity (doc §15, §6.8,
// §7.6). Mocked /state like streaming.spec.ts — no real backend needed.
// Workbench navigation is exercised through the real activity rows, never by
// poking the store.

const run = {
  id: "run_layout_e2e",
  title: "Layout Run",
  status: "active",
  phase: "generated",
  pinned: false,
  archived_at: null,
  last_message_at: null,
  created_at: "2026-08-11T00:00:00Z",
  updated_at: "2026-08-11T00:00:00Z",
};

const TASK = { id: "task_1", run_id: "run_layout_e2e", status: "completed", title: "Build" };

function previewReadyEvent(ts = "2026-08-11T00:00:00Z") {
  return {
    id: "evt_preview",
    seq: 1,
    run_id: "run_layout_e2e",
    task_id: "task_1",
    type: "preview.ready",
    ts,
    data: { preview_url: "http://127.0.0.1:3999/" },
  };
}

function fileChangedEvent(seq = 2) {
  return {
    id: "evt_file",
    seq,
    run_id: "run_layout_e2e",
    task_id: "task_1",
    type: "file.changed",
    ts: "2026-08-11T00:00:01Z",
    data: { path: "app/page.tsx" },
  };
}

function seedRun(
  page: import("@playwright/test").Page,
  tasks: unknown[],
  content = "Build it",
  events: unknown[] = [],
) {
  return Promise.all([
    page.route("**/api/library", (r) => r.fulfill({ json: { papers: [] } })),
    page.route("**/api/runs", (r) =>
      r.request().method() === "POST"
        ? r.fulfill({ json: run })
        : r.fulfill({ json: { items: [run], has_more: false, next_cursor: null } }),
    ),
    page.route("**/api/runs/run_layout_e2e/state", (r) =>
      r.fulfill({
        json: {
          run,
          messages: [
            {
              id: 1,
              public_id: "msg_user",
              run_id: "run_layout_e2e",
              role: "user",
              content,
              tool_calls: null,
              task_id: "task_1",
              created_at: "2026-08-11T00:00:00Z",
            },
          ],
          artifacts: [],
          sandbox: null,
          preview: { status: "idle", sandbox_id: null },
          pending_approvals: [],
          approvals: [],
          tasks,
          steps: [],
          event_cursor: 0,
          events,
        },
      }),
    ),
    page.route("**/api/runs/run_layout_e2e/events**", (r) =>
      r.fulfill({
        status: 200,
        contentType: "text/event-stream",
        body: ": connected\n\n",
      }),
    ),
  ]);
}

test("composer anchored visible at 1280x720", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await seedRun(page, [TASK]);
  await page.goto("/runs/run_layout_e2e");

  const composer = page.getByPlaceholder(/Ask PaperForge/i).first();
  await expect(composer).toBeVisible();

  const box = await composer.boundingBox();
  expect(box).toBeTruthy();
  const viewport = page.viewportSize();
  // Composer must sit within the viewport, not clipped below the fold.
  expect(box!.y + box!.height).toBeLessThanOrEqual(viewport!.height);
  expect(box!.x).toBeGreaterThanOrEqual(0);
});

test("sidebar toggle collapses on desktop", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await seedRun(page, []);
  await page.goto("/runs/run_layout_e2e");

  const toggle = page.getByRole("button", { name: /toggle sidebar/i });
  await expect(toggle).toBeVisible();
  const sidebar = page.locator("#app-sidebar");
  await expect(sidebar).toBeVisible();

  await toggle.click();
  // Collapsed desktop sidebar renders a narrow rail, not the 256px panel.
  await expect(
    page.getByRole("complementary", { name: /collapsed/i }),
  ).toBeVisible();
});

// Clicking a "Preview ready" activity row is the real user path into the
// workbench Preview tab (doc 7.2/7.4). It lands the workbench open.
async function openPreviewViaActivity(page: import("@playwright/test").Page) {
  await page.getByRole("button", { name: "Preview ready" }).click();
  await expect(page.getByRole("tab", { name: /preview/i })).toBeVisible();
}

test("divider drag splits conversation and workbench", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await seedRun(page, [TASK], "Build it", [previewReadyEvent()]);
  await page.goto("/runs/run_layout_e2e");

  await openPreviewViaActivity(page);

  const handle = page.locator('[data-panel-resize-handle-id]');
  await expect(handle).toHaveCount(1);
  const before = await handle.boundingBox();
  await handle.hover();
  await page.mouse.down();
  await page.mouse.move(before!.x + 80, before!.y + before!.height / 2, { steps: 5 });
  await page.mouse.up();
  const after = await handle.boundingBox();
  expect(after!.x).toBeGreaterThan(before!.x);
});

test("panel width persists across reload", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await seedRun(page, [TASK], "Build it", [previewReadyEvent()]);
  await page.goto("/runs/run_layout_e2e");

  await openPreviewViaActivity(page);

  const handle = page.locator("html").getByRole("separator").or(page.locator("#conversation-workbench"));
  const before = await handle.boundingBox();
  await handle.hover();
  await page.mouse.down();
  await page.mouse.move(before!.x + 120, before!.y + before!.height / 2, { steps: 5 });
  await page.mouse.up();
  await expect(handle).toBeVisible();
  // PanelGroup debounces the autoSaveId write to localStorage (100ms), and also
  // writes the default [54,46] on mount. Wait until the first panel's ratio has
  // actually moved past that default, so the reload restores the dragged width
  // rather than the stale default.
  await expect
    .poll(() => page.evaluate(() => {
      const raw = localStorage.getItem("react-resizable-panels:paperforge-workspace");
      if (!raw) return null;
      try {
        const state = Object.values(JSON.parse(raw))[0] as { layout?: number[] };
        const layout = state?.layout;
        return layout && layout[0] > 55 ? layout : null;
      } catch {
        return null;
      }
    }))
    .not.toBeNull();

  await page.reload();
  await openPreviewViaActivity(page);
  const after = await page.locator("html").getByRole("separator").or(page.locator("#conversation-workbench")).boundingBox();
  // autoSaveId restores the dragged size within a small tolerance.
  expect(Math.abs(after!.x - (before!.x + 120))).toBeLessThan(40);
});

test("mobile drawer opens and closes with Escape and backdrop", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedRun(page, []);
  await page.goto("/runs/run_layout_e2e");

  const toggle = page.getByRole("button", { name: /toggle sidebar/i });
  await toggle.click();
  await expect(page.locator("#app-sidebar")).toBeVisible();
  await expect(page.locator("#app-sidebar")).not.toHaveAttribute("aria-hidden", "true");

  // Escape closes.
  await page.keyboard.press("Escape");
  await expect(page.locator("#app-sidebar")).toHaveAttribute("aria-hidden", "true");

  // Backdrop closes on second open. The backdrop sits under the 16rem sidebar
  // (z-index 30 vs 40), so its center (x≈195 on a 390px viewport) falls inside
  // the open drawer and is intercepted. Click the right edge instead — the
  // region a real user can actually see and tap outside the sidebar.
  await toggle.click();
  await expect(page.locator("#app-sidebar")).not.toHaveAttribute("aria-hidden", "true");
  const backdrop = page.locator(".mobile-backdrop");
  await expect(backdrop).toBeVisible();
  const backdropBox = await backdrop.boundingBox();
  expect(backdropBox).toBeTruthy();
  await backdrop.click({
    position: {
      x: backdropBox!.width - 12,
      y: backdropBox!.height / 2,
    },
  });
  await expect(page.locator("#app-sidebar")).toHaveAttribute("aria-hidden", "true");
});

test("mobile shows single-panel workbench with back to chat", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedRun(page, [TASK], "Build it", [previewReadyEvent()]);
  await page.goto("/runs/run_layout_e2e");

  // useRunSession opens the workbench by default, and on mobile the workbench
  // replaces the conversation as a single panel (doc 6.8). The activity rows
  // live in the conversation, so assert the mobile single-panel shell directly
  // rather than navigating from a hidden activity row.
  const back = page.getByRole("button", { name: /back to chat/i });
  await expect(back).toBeVisible();

  // No horizontal resize handle on mobile.
  await expect(page.locator('[data-panel-resize-handle-id]')).toHaveCount(0);

  await back.click();
  await expect(page.getByPlaceholder(/Ask PaperForge/i).first()).toBeVisible();
});

test("no horizontal overflow at 390x844", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seedRun(page, []);
  await page.goto("/runs/run_layout_e2e");

  const widths = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(widths.scroll).toBeLessThanOrEqual(widths.client);
});

test("jump to latest reappears after scrolling up", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await seedRun(
    page,
    [TASK],
    Array(40).fill("line of build content").join("\n"),
  );
  await page.goto("/runs/run_layout_e2e");

  const viewport = page.getByTestId("conversation-viewport");
  await viewport.evaluate((el) => el.scrollTo(0, 0));
  await expect(page.getByRole("button", { name: /jump to latest/i })).toBeVisible();
});

test("turn survives reload without duplicate (doc 40.11 / 7.6)", async ({ page }) => {
  await seedRun(page, [TASK]);
  await page.goto("/runs/run_layout_e2e");

  const turn = page.locator("[data-task-id='task_1']");
  await expect(turn).toHaveCount(1);
  await expect(turn.getByText("Build it")).toBeVisible();
  await expect(turn.getByTestId("task-status")).toHaveText("Completed");

  await page.reload();
  await expect(page.locator("[data-task-id='task_1']")).toHaveCount(1);
  await expect(page.locator("[data-task-id='task_1']").getByText("Build it")).toBeVisible();
});

test("activity survives reload without duplicate and stays clickable", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await seedRun(page, [TASK], "Build it", [previewReadyEvent(), fileChangedEvent()]);
  await page.goto("/runs/run_layout_e2e");

  const turn = page.locator("[data-task-id='task_1']");
  await expect(turn).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Preview ready" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "app/page.tsx" })).toHaveCount(1);

  await page.reload();
  // Activity is rehydrated from the same /state snapshot — present, not duplicated.
  await expect(page.locator("[data-task-id='task_1']")).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Preview ready" })).toHaveCount(1);
  await expect(page.getByRole("button", { name: "app/page.tsx" })).toHaveCount(1);

  // Still navigable to the correct workbench tab after reload.
  await page.getByRole("button", { name: "Preview ready" }).click();
  await expect(page.getByRole("tab", { name: /preview/i })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await page.getByRole("button", { name: "app/page.tsx" }).click();
  await expect(page.getByRole("tab", { name: /^changes$/i })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("clicking a Preview ready activity opens the Preview tab", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await seedRun(page, [TASK], "Build it", [previewReadyEvent()]);
  await page.goto("/runs/run_layout_e2e");

  await page.getByRole("button", { name: "Preview ready" }).click();
  await expect(page.getByRole("tab", { name: /preview/i })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("clicking a file activity opens the Code tab", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await seedRun(page, [TASK], "Build it", [
    {
      id: "evt_file",
      seq: 1,
      run_id: "run_layout_e2e",
      task_id: "task_1",
      type: "file.created",
      ts: "2026-08-11T00:00:00Z",
      data: { path: "app/page.tsx" },
    },
  ]);
  await page.goto("/runs/run_layout_e2e");

  // File-created activity navigates to the Code tab.
  await page.getByRole("button", { name: "app/page.tsx" }).click();
  await expect(page.getByRole("tab", { name: /^code$/i })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("clicking a verification activity opens the Tests tab", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await seedRun(page, [TASK], "Build it", [
    {
      id: "evt_verify",
      seq: 1,
      run_id: "run_layout_e2e",
      task_id: "task_1",
      type: "verification.completed",
      ts: "2026-08-11T00:00:00Z",
      data: { report_id: "rep_1", passed: true },
    },
  ]);
  await page.goto("/runs/run_layout_e2e");

  await page.getByRole("button", { name: "Verification complete" }).click();
  await expect(page.getByRole("tab", { name: /^tests$/i })).toHaveAttribute(
    "aria-selected",
    "true",
  );
});

test("internal store is not exposed on the production window", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await seedRun(page, [TASK]);
  await page.goto("/runs/run_layout_e2e");

  const exposed = await page.evaluate(() => "useAppStore" in window);
  expect(exposed).toBe(false);
});

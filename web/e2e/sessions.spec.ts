import { expect, test, type Page } from "@playwright/test";

// PR-5A session management (doc §9.2): server-driven search, status filter,
// paper filter, cursor pagination, grouping (Pinned/Today/Previous 7 days/
// Older), and rename/archive/delete via accessible dialogs. Fully mocked so no
// real backend or Docker is needed. Run with --repeat-each=8.

const NOW = Date.now();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function iso(offsetMs: number): string {
  return new Date(NOW + offsetMs).toISOString();
}

// 74 sessions: enough to cross the default page size (50) and force pagination.
function buildSessions() {
  const sessions: any[] = [];
  for (let i = 74; i >= 1; i--) {
    const pinned = i >= 73;
    sessions.push({
      id: `run_${i}`,
      title: i === 74 ? "Alpha Session" : `Session ${i}`,
      status: i % 5 === 0 ? "error" : i % 3 === 0 ? "running" : "active",
      phase: "generated",
      pinned,
      archived_at: null,
      last_message_at: iso(-i * DAY),
      created_at: iso(-i * DAY),
      updated_at: iso(-i * DAY),
      product_status:
        i % 5 === 0 ? "failed" : i % 3 === 0 ? "working" : null,
    });
  }
  sessions.push({
    id: "run_waiting",
    title: "Needs Review",
    status: "active",
    phase: "generated",
    pinned: false,
    archived_at: null,
    last_message_at: iso(0),
    created_at: iso(-2 * DAY),
    updated_at: iso(-2 * DAY),
    product_status: "waiting_for_you",
  });
  sessions.push({
    id: "run_archived",
    title: "Old Archived",
    status: "active",
    phase: "generated",
    pinned: false,
    archived_at: iso(-30 * DAY),
    last_message_at: iso(-30 * DAY),
    created_at: iso(-40 * DAY),
    updated_at: iso(-30 * DAY),
    product_status: null,
  });
  return sessions;
}

const ALL = buildSessions();

function filterSessions(params: URLSearchParams): any[] {
  const q = params.get("q");
  const status = params.get("status");
  const archived = params.get("archived") === "true";
  const cursor = params.get("cursor");
  const limit = Number(params.get("limit") || 50);

  let list = ALL.filter((s) => (archived ? s.archived_at != null : s.archived_at == null));
  if (q) {
    const needle = q.toLowerCase();
    list = list.filter(
      (s) => s.title.toLowerCase().includes(needle) || s.id.toLowerCase().includes(needle),
    );
  }
  if (status) list = list.filter((s) => s.product_status === status);

  // Stable sort: pinned DESC, activity DESC, created_at DESC, id DESC.
  const activity = (s: any) => s.last_message_at || s.created_at;
  list.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    if (activity(a) !== activity(b)) return activity(a) < activity(b) ? 1 : -1;
    if (a.created_at !== b.created_at) return a.created_at < b.created_at ? 1 : -1;
    return a.id < b.id ? 1 : -1;
  });

  let start = 0;
  if (cursor) {
    const [cp, ca, cc, cid] = JSON.parse(atob(cursor));
    start = list.findIndex(
      (s) =>
        (s.pinned ? 1 : 0) === (cp ? 1 : 0) &&
        activity(s) === ca &&
        s.created_at === cc &&
        s.id === cid,
    ) + 1;
    if (start <= 0) start = list.length;
  }
  return list.slice(start, start + limit);
}

function encodeCursor(s: any): string {
  return btoa(
    JSON.stringify([s.pinned ? 1 : 0, s.last_message_at || s.created_at, s.created_at, s.id]),
  );
}

async function seedSessions(page: Page) {
  await page.route((url) => url.pathname === "/api/runs", async (route) => {
    const req = route.request();
    if (req.method() === "POST") {
      await route.fulfill({ json: ALL.find((s) => s.id === "run_0") });
      return;
    }
    const url = new URL(req.url());
    const pageResults = filterSessions(url.searchParams);
    const hasMore = pageResults.length > 0 && pageResults.length === Number(url.searchParams.get("limit") || 50);
    const nextCursor = hasMore ? encodeCursor(pageResults[pageResults.length - 1]) : null;
    await route.fulfill({
      json: { items: pageResults, has_more: hasMore, next_cursor: nextCursor },
    });
  });
  // Non-list routes: PATCH/POST archive/restore/DELETE all succeed.
  await page.route("**/api/runs/**", async (route) => {
    await route.fulfill({ json: { restored: true, archived_at: null, status: "deleted" } });
  });
  await page.route("**/api/library", (r) => r.fulfill({ json: { papers: [] } }));
}

async function openSessions(page: Page) {
  await page.goto("/");
  await expect(page.getByRole("button", { name: /new run/i })).toBeVisible({ timeout: 15_000 });
}

test("lists sessions grouped with pinned first", async ({ page }) => {
  test.setTimeout(60_000);
  await seedSessions(page);
  await openSessions(page);

  await expect(page.getByText("Alpha Session")).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("Pinned", { exact: true })).toBeVisible();
  await expect(page.getByText("Today", { exact: true })).toBeVisible();
});

test("search filters sessions server-side", async ({ page }) => {
  test.setTimeout(60_000);
  await seedSessions(page);
  await openSessions(page);

  const search = page.getByLabel("Search sessions");
  await search.fill("Needs Review");
  await expect(page.getByText("Needs Review")).toBeVisible();
  await expect(page.getByText("Alpha Session")).toHaveCount(0);
});

test("status filter shows only failed sessions", async ({ page }) => {
  test.setTimeout(60_000);
  await seedSessions(page);
  await openSessions(page);

  await page.getByLabel("Filter by status").selectOption("failed");
  await expect(page.getByText("Session 5", { exact: true })).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText("Alpha Session")).toHaveCount(0);
});

test("load more paginates past 50 sessions", async ({ page }) => {
  test.setTimeout(60_000);
  await seedSessions(page);
  await openSessions(page);

  // 74 active sessions; first page 50, then load more to reach the older ones.
  await expect(page.getByRole("button", { name: /load more/i })).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: /load more/i }).click();
  await expect(page.getByText("Older", { exact: true })).toBeVisible({ timeout: 10_000 });
});

test("rename via dialog updates the title", async ({ page }) => {
  test.setTimeout(60_000);
  await seedSessions(page);
  await openSessions(page);

  const row = page.locator("li", { hasText: "Alpha Session" });
  await row.hover();
  await row.getByRole("button", { name: /Menu for Alpha Session/ }).click();
  await page.getByRole("button", { name: "Rename" }).click();

  await expect(page.getByRole("dialog", { name: "Rename session" })).toBeVisible();
  await page.getByLabel("Session name").fill("Renamed Session");
  const patch = page.waitForRequest((request) => request.method() === "PATCH" && request.url().endsWith("/api/runs/run_74"));
  await page.getByRole("button", { name: "Save" }).click();
  expect((await patch).postDataJSON()).toEqual({ title: "Renamed Session" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("archive opens a confirmation dialog", async ({ page }) => {
  test.setTimeout(60_000);
  await seedSessions(page);
  await openSessions(page);

  const row = page.locator("li", { hasText: "Alpha Session" });
  await row.hover();
  await row.getByRole("button", { name: /Menu for Alpha Session/ }).click();
  await page.getByRole("button", { name: "Archive", exact: true }).click();

  await expect(page.getByRole("dialog", { name: "Archive session" })).toBeVisible();
  await page.getByRole("button", { name: "Archive", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("delete opens a destructive confirmation dialog", async ({ page }) => {
  test.setTimeout(60_000);
  await seedSessions(page);
  await openSessions(page);

  const row = page.locator("li", { hasText: "Alpha Session" });
  await row.hover();
  await row.getByRole("button", { name: /Menu for Alpha Session/ }).click();
  await page.getByRole("button", { name: "Delete" }).click();

  await expect(page.getByRole("dialog", { name: "Delete session" })).toBeVisible();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

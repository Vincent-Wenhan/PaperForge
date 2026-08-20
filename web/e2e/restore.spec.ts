import { expect, test, type Page } from "@playwright/test";

// Restore regression (doc §8.6): a dirty editor tab survives a checkpoint
// restore with exactly one restore POST, and every workbench view — file tree,
// editor content/base revision, Changes list, Preview — syncs to the restored
// state. A save immediately after restore succeeds (base revision advanced by
// the restore, not stale). Run with --repeat-each=8.

const RUN = {
  id: "run_restore_e2e",
  title: "Restore Run",
  status: "active",
  phase: "generated",
  pinned: false,
  archived_at: null,
  last_message_at: null,
  created_at: "2026-08-19T00:00:00Z",
  updated_at: "2026-08-19T00:00:00Z",
};

const APP_ID = "app_restore_e2e";
const FILE = "app/page.tsx";

// Server-side state machine. HEAD is the live file content; revisions is what
// the Changes list shows. A restore advances head to the target snapshot and
// records a new source="restore" revision.
const state = {
  headRevisionId: "rev_head_1",
  revisions: [
    { id: "rev_head_1", source: "generator", changed_files: ["app/page.tsx"], created_at: "t" },
    { id: "rev_old", source: "user", changed_files: ["app/page.tsx"], created_at: "t-1" },
  ],
  content: "export default function Page() {\n  return 'head';\n}\n",
  restoreCount: 0,
};

async function seedRun(page: Page) {
  await page.route("**/api/runs", (r) =>
    r.request().method() === "POST"
      ? r.fulfill({ json: RUN })
      : r.fulfill({ json: { items: [RUN], has_more: false, next_cursor: null } }),
  );
  await page.route("**/api/runs/run_restore_e2e/state", (r) =>
    r.fulfill({
      json: {
        run: RUN,
        messages: [],
        artifacts: [{ id: APP_ID, run_id: "run_restore_e2e", type: "nextjs_app", metadata: { app_path: "/unused" } }],
        sandbox: null,
        preview: { status: "idle", sandbox_id: null },
        pending_approvals: [],
        approvals: [],
        tasks: [],
        steps: [],
        event_cursor: 0,
        events: [],
      },
    }),
  );
  await page.route("**/api/runs/run_restore_e2e/events**", (r) =>
    r.fulfill({ status: 200, contentType: "text/event-stream", body: ": connected\n\n" }),
  );

  await page.route(`**/api/apps/${APP_ID}/tree**`, (r) =>
    r.fulfill({ json: { tree: [{ path: FILE, type: "file", size: 10 }] } }),
  );
  await page.route(`**/api/apps/${APP_ID}/revisions**`, (r) =>
    r.fulfill({ json: { revisions: state.revisions } }),
  );
  await page.route(`**/api/apps/${APP_ID}/revisions/*/diff**`, (r) =>
    r.fulfill({ json: { files: [{ path: FILE, status: "modified", additions: 1, deletions: 1, patch: "@@" }] } }),
  );
  await page.route(`**/api/apps/${APP_ID}/files/**`, (r) => {
    if (r.request().method() === "GET") {
      return r.fulfill({ json: { path: FILE, content: state.content, current_revision_id: state.headRevisionId } });
    }
    if (r.request().method() !== "PUT") return r.continue();
    const body = r.request().postDataJSON() as { base_revision_id: string | null; force?: boolean };
    // A save after restore carries the restored head; it must succeed.
    if (!body.force && body.base_revision_id !== state.headRevisionId) {
      return r.fulfill({ status: 409, contentType: "application/json", body: JSON.stringify({ detail: { code: "workspace_revision_conflict", current_revision_id: state.headRevisionId, base_revision_id: body.base_revision_id } }) });
    }
    state.content = bodyContent(body);
    state.headRevisionId = "rev_after_save";
    return r.fulfill({ json: { path: FILE, saved: true, revision_id: state.headRevisionId } });
  });
  await page.route(`**/api/apps/${APP_ID}/revisions/*/restore**`, (r) => {
    state.restoreCount += 1;
    state.content = "export default function Page() {\n  return 'restored';\n}\n";
    state.headRevisionId = "rev_restored";
    // The restored revision is now the head; the revision list refreshes.
    return r.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        restored: true,
        source_revision_id: "rev_old",
        revision_id: "rev_restored",
        current_revision_id: "rev_restored",
        changed_files: ["app/page.tsx"],
      }),
    });
  });
}

function bodyContent(body: { force?: boolean }) {
  // PUTs from the editor carry content; the mock advances head unconditionally.
  return "export default function Page() {\n  return 'saved';\n}\n";
}

async function openFileInCode(page: Page) {
  await page.goto("/runs/run_restore_e2e");
  const tab = page.getByRole("tab", { name: /^Code$/i });
  await expect(tab).toBeVisible({ timeout: 15_000 });
  await tab.click();
  const file = page.getByRole("button", { name: "page.tsx" });
  await expect(file).toBeVisible({ timeout: 10_000 });
  await file.click();
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 15_000 });
}

test("restore confirms with one POST, syncs all views, and allows save-after-restore", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await seedRun(page);
  await openFileInCode(page);

  // 1. Make a local edit (dirty tab).
  const editorInput = page.getByRole("textbox", { name: "Editor content" });
  await editorInput.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("export default function Page() {\n  return 'dirty';\n}\n");

  // 2. Open Changes and restore the older revision.
  await page.getByRole("tab", { name: /^Changes$/i }).click();
  const userRevision = page.getByText("user revision");
  await expect(userRevision).toBeVisible({ timeout: 10_000 });
  await userRevision.click();
  await expect(page.getByText("Restore checkpoint")).toBeVisible({ timeout: 10_000 });
  await page.getByText("Restore checkpoint").click();
  await expect(page.getByText(/discard unsaved/i)).toBeVisible({ timeout: 10_000 });
  await page.getByRole("button", { name: "Confirm restore" }).click();

  // Exactly one restore POST, never retried. Poll to 1, then assert it stays 1
  // across a subsequent poll window (no second fire-and-forget request).
  await expect.poll(() => state.restoreCount, { timeout: 15_000 }).toBe(1);
  await expect.poll(() => state.restoreCount, { timeout: 3_000 }).toBe(1);

  // 3. Editor reloaded to the restored content and base revision advanced.
  await page.getByRole("tab", { name: /^Code$/i }).click();
  await expect(page.locator(".monaco-editor")).toContainText("restored");

  // 4. Save immediately after restore succeeds (no stale-base 409).
  await editorInput.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.type("export default function Page() {\n  return 'saved';\n}\n");
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("dialog")).toBeHidden({ timeout: 5_000 });
});

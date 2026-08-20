import { expect, test, type Page } from "@playwright/test";

// Conflict workflow with mocked /state + real app-file routes (doc §8.1
// optimistic concurrency). Proves the 409 surface end to end — local buffer
// survives, "重新载入" re-reads server content, and force only fires on the
// explicit "使用我的版本" click. Run with --repeat-each=8 to prove the flow is
// deterministic (no window.confirm, no auto-force, no sleep).

const RUN = {
  id: "run_conflict_e2e",
  title: "Conflict Run",
  status: "active",
  phase: "generated",
  pinned: false,
  archived_at: null,
  last_message_at: null,
  created_at: "2026-08-19T00:00:00Z",
  updated_at: "2026-08-19T00:00:00Z",
};

const APP_ID = "app_conflict_e2e";
const FILE = "app/page.tsx";
const SERVER_CONTENT = "export default function Page() {\n  return null;\n}\n";
const AGENT_CONTENT = "// agent update\nexport default function Page() {\n  return null;\n}\n";
const LOCAL_CONTENT = "export default function Page() {\n  return <p>local edit</p>;\n}\n";

// Server-side head revision; advanced by the "agent" PUT below. The open tab's
// base revision stays behind, so a non-forced save is a guaranteed 409.
const head = { rev: "rev_head_1" };

async function seedRun(page: Page) {
  await page.route("**/api/runs", (r) =>
    r.request().method() === "POST"
      ? r.fulfill({ json: RUN })
      : r.fulfill({ json: { items: [RUN], has_more: false, next_cursor: null } }),
  );
  await page.route("**/api/runs/run_conflict_e2e/state", (r) =>
    r.fulfill({
      json: {
        run: RUN,
        messages: [],
        artifacts: [
          {
            id: APP_ID,
            run_id: "run_conflict_e2e",
            type: "nextjs_app",
            metadata: { app_path: "/unused" },
          },
        ],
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
  await page.route("**/api/runs/run_conflict_e2e/events**", (r) =>
    r.fulfill({ status: 200, contentType: "text/event-stream", body: ": connected\n\n" }),
  );

  // File tree: the seeded file. Note the query string is part of the matched
  // URL in Playwright globs, hence the trailing **.
  await page.route(`**/api/apps/${APP_ID}/tree**`, (r) =>
    r.fulfill({ json: { tree: [{ path: FILE, type: "file", size: 10 }] } }),
  );
  // Revisions: a single head revision.
  await page.route(`**/api/apps/${APP_ID}/revisions**`, (r) =>
    r.fulfill({ json: { revisions: [{ id: head.rev, source: "generator" }] } }),
  );
  // Single files route dispatching on method: GET reads server content, PUT
  // enforces the optimistic-concurrency gate (only force or a matching base
  // succeeds; a stale base gets a 409).
  await page.route(`**/api/apps/${APP_ID}/files/**`, (r) => {
    if (r.request().method() === "GET") {
      return r.fulfill({
        json: { path: FILE, content: `${SERVER_CONTENT}\n// ${head.rev}\n`, current_revision_id: head.rev },
      });
    }
    // PUT only here — other verbs fall through to the real backend.
    if (r.request().method() !== "PUT") return r.continue();
    const body = r.request().postDataJSON() as {
      base_revision_id: string | null;
      force?: boolean;
    };
    if (!body.force && body.base_revision_id !== head.rev) {
      return r.fulfill({
        status: 409,
        contentType: "application/json",
        body: JSON.stringify({
          detail: {
            code: "workspace_revision_conflict",
            current_revision_id: head.rev,
            base_revision_id: body.base_revision_id,
            message: "File was updated by the agent",
          },
        }),
      });
    }
    // Both a matching base and a force write succeed and advance the head.
    head.rev = "rev_head_2";
    return r.fulfill({ json: { path: FILE, saved: true, revision_id: head.rev } });
  });
}

async function openFileInCode(page: Page) {
  await page.goto("/runs/run_conflict_e2e");
  const tab = page.getByRole("tab", { name: /^Code$/i });
  await expect(tab).toBeVisible({ timeout: 15_000 });
  await tab.click();
  await expect(page.getByRole("tab", { name: /^Code$/i })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  const file = page.getByRole("button", { name: "page.tsx" });
  await expect(file).toBeVisible({ timeout: 10_000 });
  await file.click();
  await expect(page.locator(".monaco-editor")).toBeVisible({ timeout: 15_000 });
}

test("409 keeps local buffer, reload pulls server content, force only on click", async ({
  page,
}) => {
  test.setTimeout(60_000);
  await seedRun(page);
  await openFileInCode(page);

  // 1. Make a local edit (dirty buffer). Monaco exposes its input surface as an
  //    accessible textbox ("Editor content"); focus it and select-all + type.
  const editorInput = page.getByRole("textbox", { name: "Editor content" });
  await editorInput.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.type(LOCAL_CONTENT);

  // 2. The agent advances the head behind the user's back.
  head.rev = "rev_agent";

  // 3. Save → 409 → conflict dialog; local buffer still present.
  await page.keyboard.press("Control+s");
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible({ timeout: 10_000 });
  await expect(dialog.getByRole("heading", { name: "文件已被 Agent 更新" })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "使用我的版本" })).toBeVisible();

  // Editor still holds the LOCAL edit (never replaced by server content).
  await expect(page.locator(".monaco-editor")).toContainText("local edit");

  // 4. Reload re-reads server content and clears the conflict. The GET returns
  //    the agent content.
  await dialog.getByRole("button", { name: "重新载入" }).click();
  await expect(dialog).toBeHidden({ timeout: 10_000 });
  await expect(page.locator(".monaco-editor")).toContainText("// rev_agent");

  // 5. Force only on explicit click: the agent advances the head AGAIN after
  //    reload, then a local edit + save hits a fresh 409. Only the explicit
  //    "使用我的版本" click carries force=true and succeeds.
  head.rev = "rev_agent_2";
  await editorInput.focus();
  await page.keyboard.press("Control+a");
  await page.keyboard.type(LOCAL_CONTENT);
  await page.keyboard.press("Control+s");
  await expect(page.getByRole("dialog")).toBeVisible({ timeout: 10_000 });

  await page.getByRole("button", { name: "使用我的版本" }).click();
  await expect(page.getByRole("dialog")).toBeHidden({ timeout: 10_000 });
  await expect(page.locator(".monaco-editor")).toContainText("local edit");
});

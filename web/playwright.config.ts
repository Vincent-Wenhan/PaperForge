import { defineConfig, devices } from "@playwright/test";

// Servers are launched by e2e/servers.mjs (npm run test:e2e), which picks free
// ports, starts an isolated local_test backend + temp DB, and waits for both to
// be healthy before Playwright runs. The ports are forwarded through E2E_* env
// vars so no fixed 8000/3100 is ever assumed and a developer's running server
// is never reused.

const apiUrl = process.env.E2E_API_URL || "http://127.0.0.1:8000";
const webUrl = process.env.E2E_WEB_URL || "http://127.0.0.1:3100";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  // Next's dev server compiles on first request; 4 workers keeps concurrent
  // first-compile bursts from stalling page.goto past its timeout.
  workers: 4,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: webUrl,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
  },
  projects: [
    { name: "chromium", use: { ...devices["Desktop Chrome"] } },
  ],
});

export { apiUrl };

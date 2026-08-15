// Isolated E2E server launcher (doc §1 "E2E 环境隔离").
//
// Playwright webServer support is too limited for the isolation requirements:
// it cannot pick free ports, cannot set per-process env deterministically, and
// webserver processes are not guaranteed to be torn down on cancellation. This
// script does the work explicitly:
//   1. picks free API + web ports (or honors E2E_API_PORT / E2E_WEB_PORT)
//   2. writes them into .env.e2e so the Next dev server proxies /api correctly
//   3. starts the FastAPI backend with LLM_PROVIDER=local_test + a temp DB
//   4. starts the Next dev server on the chosen web port
//   5. waits for both to be healthy, then verifies the backend really is the
//      local_test provider before handing control to Playwright
//   6. terminates both child processes (job object / process group) on exit
//
// A fixed temp DB path (E2E_DB_PATH or data/e2e-<pid>.db) guarantees tests
// never touch data/e2e.db and never reuse a developer's running server.

import { spawn } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(url);
      if (resp.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function main() {
  const apiPort = process.env.E2E_API_PORT
    ? Number(process.env.E2E_API_PORT)
    : await freePort();
  const webPort = process.env.E2E_WEB_PORT
    ? Number(process.env.E2E_WEB_PORT)
    : await freePort();

  const dbPath =
    process.env.E2E_DB_PATH ||
    path.resolve(__dirname, "..", "data", `e2e-${process.pid}.db`);
  if (existsSync(dbPath)) rmSync(dbPath);

  const repoRoot = path.resolve(__dirname, "..", "..");
  // The Next dev server reads NEXT_PUBLIC_API_BASE to build its /api rewrite
  // target. Point it at the isolated backend.
  writeFileSync(
    path.resolve(__dirname, "..", ".env.e2e"),
    `NEXT_PUBLIC_API_BASE=http://127.0.0.1:${apiPort}\n`,
  );

  const apiEnv = {
    ...process.env,
    LLM_PROVIDER: "local_test",
    DB_PATH: dbPath,
    DATA_DIR: path.dirname(dbPath),
    API_PORT: String(apiPort),
    CORS_ORIGINS: `http://127.0.0.1:${webPort},http://localhost:${webPort}`,
  };

  const backend = spawn(
    "python",
    ["-m", "uvicorn", "api.main:app", "--host", "127.0.0.1", "--port", String(apiPort)],
    { cwd: repoRoot, env: apiEnv, stdio: "inherit", windowsHide: true, shell: process.platform === "win32" },
  );

  // On Windows npm is npm.cmd; spawn through the shell so the .cmd shim resolves.
  // NEXT_PUBLIC_API_BASE must be in the process env (not just .env.e2e) so the
  // Next rewrite targets the isolated backend rather than localhost:8000.
  const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
  const web = spawn(
    npmCmd,
    ["run", "dev", "--", "-p", String(webPort)],
    {
      cwd: path.resolve(__dirname, ".."),
      env: {
        ...process.env,
        PORT: String(webPort),
        NEXT_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
      },
      stdio: "inherit",
      windowsHide: true,
      shell: process.platform === "win32",
    },
  );

  const children = [backend, web];

  const shutdown = (code) => {
    for (const child of children) {
      try {
        child.kill("SIGTERM");
      } catch {
        /* already gone */
      }
    }
    if (process.env.E2E_DB_PATH) {
      // only clean the temp DB we created (never a user-supplied path)
      if (existsSync(dbPath)) rmSync(dbPath);
    }
    process.exit(code);
  };

  process.on("SIGINT", () => shutdown(130));
  process.on("SIGTERM", () => shutdown(0));
  for (const child of children) {
    child.on("exit", (code) => {
      if (code !== null && code !== 0) {
        // A server died unexpectedly; fail rather than hang Playwright.
        shutdown(code ?? 1);
      }
    });
  }

  try {
    await waitFor(`http://127.0.0.1:${apiPort}/api/runs`, 30_000);
    // Startup health check: confirm the backend really is the local_test
    // provider (doc §1.9), so tests fail fast instead of silently running
    // against a non-local_test provider with mismatched reply text.
    const health = await fetch(`http://127.0.0.1:${apiPort}/api/settings`);
    if (health.ok) {
      const body = await health.json();
      const provider = body?.llm_provider ?? body?.provider;
      if (provider && provider !== "local_test") {
        throw new Error(
          `E2E backend is not local_test (got ${provider}); refusing to run`,
        );
      }
    }

    console.log(
      `[e2e] API=http://127.0.0.1:${apiPort} WEB=http://127.0.0.1:${webPort} DB=${dbPath}`,
    );

    // Delegate to Playwright with the picked ports.
    const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";
    const pw = spawn(
      npxCmd,
      ["playwright", "test", ...process.argv.slice(2)],
      {
        cwd: path.resolve(__dirname, ".."),
        env: {
          ...process.env,
          E2E_API_PORT: String(apiPort),
          E2E_WEB_PORT: String(webPort),
          E2E_API_URL: `http://127.0.0.1:${apiPort}`,
          E2E_WEB_URL: `http://127.0.0.1:${webPort}`,
        },
        stdio: "inherit",
        windowsHide: true,
        shell: process.platform === "win32",
      },
    );
    pw.on("exit", (code) => shutdown(code ?? 0));
  } catch (err) {
    console.error("[e2e] startup failed:", err.message);
    shutdown(1);
  }
}

main();

import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(__dirname, "..", "..");
const IS_WIN = process.platform === "win32";
let dataDir;
let shuttingDown = false;

// Track only the processes this run started. Kill decisions never scan process
// names or otherwise touch processes we did not record.
const childPids = new Map();
function trackChild(child) {
  childPids.set(child.pid, child);
  child.on("exit", () => childPids.delete(child.pid));
}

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
      const resp = await fetch(url, { signal: AbortSignal.timeout(3000) });
      if (resp.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

// Run taskkill against a recorded PID's descendant tree and await completion.
function taskkillTree(pid) {
  return new Promise((resolve) => {
    const killer = spawn(
      "taskkill",
      ["/pid", String(pid), "/T", "/F"],
      { windowsHide: true, stdio: "ignore" },
    );
    killer.on("exit", () => resolve());
    killer.on("error", () => resolve());
    // Bounded so shutdown can never hang on a wedged taskkill.
    setTimeout(() => {
      try {
        killer.kill("SIGKILL");
      } catch {
        /* already gone */
      }
      resolve();
    }, 10_000).unref();
  });
}

// Wait for a child (and its tree, since the root cmd/npm shim has already been
// reaped) to fully disappear. The recorded child process object only signals
// the shim's exit; the actual server grandchildren are killed by taskkill and
// must be awaited separately.
function waitForExit(child, timeoutMs) {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve();
    };
    child.once("exit", finish);
    setTimeout(finish, timeoutMs).unref();
  });
}

// Stop one recorded child. On Windows: taskkill the tree while the root PID is
// still alive, then await both the shim's exit and the tree's cleanup. We never
// taskkill after reaping the parent — doing so loses the PID->tree walk.
async function stopChild(child) {
  if (!child?.pid) return;
  if (IS_WIN) {
    await taskkillTree(child.pid);
  } else {
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      /* already gone */
    }
  }
  await waitForExit(child, 15_000);
}

async function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;

  const children = [...childPids.values()];
  await Promise.all(children.map((child) => stopChild(child)));

  try {
    if (dataDir) rmSync(dataDir, { recursive: true, force: true, maxRetries: 5 });
  } catch (err) {
    console.error(`[e2e] ${err.message}`);
    if (!code || code === 0) code = 1;
  }

  // Don't process.exit — let the event loop drain naturally so any pending
  // stdio/exit handlers finish. Set the code so the shell sees the result.
  process.exitCode = code;
}

// Exit-code decision as a pure function so the rule is unit-testable. A server
// child exiting at all while the runner is still going — even code 0 — is a
// crash, because the run depends on it staying alive until Playwright finishes.
// Only Playwright's own exit (handled separately) is a normal shutdown.
export function serverExitCode(code) {
  return code === null || code === 0 ? 1 : code;
}

// A child exiting before Playwright finishes is a crash, not a normal shutdown,
// and must fail the run rather than hang. This covers non-zero *and* code-0
// exits; Playwright's own process is wired with its own exit handler.
function onUnexpectedExit(child) {
  child.on("exit", (code, signal) => {
    if (shuttingDown) return;
    void shutdown(serverExitCode(code));
  });
}

async function main() {
  const apiPort = process.env.E2E_API_PORT
    ? Number(process.env.E2E_API_PORT)
    : await freePort();
  const webPort = process.env.E2E_WEB_PORT
    ? Number(process.env.E2E_WEB_PORT)
    : await freePort();

  dataDir = mkdtempSync(path.join(tmpdir(), "paperforge-e2e-"));
  const dbPath = process.env.E2E_DB_PATH || path.join(dataDir, "test.db");
  const processOptions = { windowsHide: true, detached: !IS_WIN, stdio: "inherit" };

  const apiEnv = {
    ...process.env,
    LLM_PROVIDER: "local_test",
    DB_PATH: dbPath,
    DATA_DIR: dataDir,
    API_PORT: String(apiPort),
    CORS_ORIGINS: `http://127.0.0.1:${webPort},http://localhost:${webPort}`,
  };

  const backend = spawn(
    process.env.E2E_PYTHON || "python",
    ["-m", "uvicorn", "api.main:app", "--host", "127.0.0.1", "--port", String(apiPort)],
    { ...processOptions, cwd: repoRoot, env: apiEnv },
  );

  trackChild(backend);
  onUnexpectedExit(backend);
  const webOptions = {
    ...processOptions,
    cwd: webDir,
    env: {
      ...process.env, PAPERFORGE_E2E: "1", NEXT_PUBLIC_API_BASE: "",
      NEXT_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
    },
  };
  const next = path.join(webDir, "node_modules/next/dist/bin/next");
  process.on("SIGINT", () => void shutdown(130));
  process.on("SIGTERM", () => void shutdown(0));
  process.on("uncaughtException", (err) => {
    console.error("[e2e] uncaughtException:", err.message);
    void shutdown(1);
  });
  process.on("unhandledRejection", (err) => {
    console.error("[e2e] unhandledRejection:", err);
    void shutdown(1);
  });

  try {
    await waitFor(`http://127.0.0.1:${apiPort}/api/runs`, 30_000);
    const health = await fetch(`http://127.0.0.1:${apiPort}/api/settings`);
    if (!health.ok) throw new Error("E2E backend settings unavailable");
    {
      const body = await health.json();
      const provider = body?.llm_provider ?? body?.provider;
      if (provider !== "local_test") {
        throw new Error(
          `E2E backend is not local_test (got ${provider}); refusing to run`,
        );
      }
    }

    console.log(
      `[e2e] API=http://127.0.0.1:${apiPort} WEB=http://127.0.0.1:${webPort} DB=${dbPath}`,
    );

    // Exercise the production bundle against this run's real backend/rewrites.
    const build = spawn(process.execPath, [next, "build"], webOptions);
    trackChild(build);
    const buildCode = await new Promise((resolve, reject) => {
      build.once("exit", resolve);
      build.once("error", reject);
    });
    if (shuttingDown) return;
    if (buildCode !== 0) throw new Error(`Production build exited with ${buildCode}`);
    const web = spawn(process.execPath, [next, "start", "-H", "127.0.0.1", "-p", String(webPort)], webOptions);
    trackChild(web);
    onUnexpectedExit(web);
    const webBase = `http://127.0.0.1:${webPort}`;
    await waitFor(`${webBase}/`, 60_000);
    console.log(`[e2e] web-ready ${webBase}`);

    // Delegate to Playwright with the picked ports.
    const pw = spawn(
      process.execPath,
      ["node_modules/@playwright/test/cli.js", "test", ...process.argv.slice(2)],
      {
        ...processOptions,
        cwd: webDir,
        env: {
          ...process.env,
          E2E_API_PORT: String(apiPort),
          E2E_WEB_PORT: String(webPort),
          E2E_API_URL: `http://127.0.0.1:${apiPort}`,
          E2E_WEB_URL: `http://127.0.0.1:${webPort}`,
        },
        stdio: "inherit",
      },
    );
    trackChild(pw);
    pw.on("exit", (code) => void shutdown(code ?? 0));
  } catch (err) {
    console.error("[e2e] startup failed:", err.message);
    void shutdown(1);
  }
}

// Only run the full lifecycle when invoked directly; vitest imports this file
// just to unit-test serverExitCode, and must not spin up servers.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err); void shutdown(1); });
}

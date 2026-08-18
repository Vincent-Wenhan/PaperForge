// Isolated E2E server launcher (doc §1 "E2E 环境隔离").
//
// Playwright webServer support is too limited for the isolation requirements:
// it cannot pick free ports, cannot set per-process env deterministically, and
// webserver processes are not guaranteed to be torn down on cancellation. This
// script does the work explicitly:
//   1. picks free API + web ports (or honors E2E_API_PORT / E2E_WEB_PORT)
//   2. writes them into web/.env.e2e so the Next dev server proxies /api
//   3. starts the FastAPI backend with LLM_PROVIDER=local_test + a temp DB
//   4. starts the Next dev server on the chosen web port
//   5. waits for both to be healthy, then verifies the backend really is the
//      local_test provider before handing control to Playwright
//   6. terminates this run's own process trees, then deletes only the resources
//      it created (generated DB + .env.e2e)
//
// Resource ownership — this script deletes ONLY what it created, and only after
// its children have exited:
//   - generatedDb: true when the DB path was auto-derived (data/e2e-<pid>.db);
//     deleted on exit with -wal/-shm. A user-supplied E2E_DB_PATH is never
//     deleted.
//   - envFileOwned: true only when web/.env.e2e did not exist at launch. When it
//     did exist, its prior contents are restored on exit instead of deleted.

import { spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(__dirname, "..");
const repoRoot = path.resolve(__dirname, "..", "..");
const envFilePath = path.resolve(webDir, ".env.e2e");

const IS_WIN = process.platform === "win32";

// A temp DB path (E2E_DB_PATH or data/e2e-<pid>.db) guarantees tests never
// touch data/e2e.db and never reuse a developer's running server.
const generatedDb = !process.env.E2E_DB_PATH;
const dbPath = process.env.E2E_DB_PATH
  ? path.resolve(process.env.E2E_DB_PATH)
  : path.resolve(__dirname, "..", "data", `e2e-${process.pid}.db`);

// If web/.env.e2e already existed, capture it now and restore on exit. Only a
// file we created ourselves is deleted outright. A pre-existing file we cannot
// read is fatal — continuing would overwrite bytes we could never restore.
const envFileOwned = !existsSync(envFilePath);
const envFilePrior = envFileOwned ? null : safeRead(envFilePath);
if (!envFileOwned && envFilePrior === null) {
  console.error(`[e2e] cannot read pre-existing ${envFilePath}; refusing to overwrite`);
  process.exit(1);
}

let shuttingDown = false;

// Track only the processes this run started. Kill decisions never scan process
// names or otherwise touch processes we did not record.
const childPids = new Map();
function trackChild(child) {
  childPids.set(child.pid, child);
  child.on("exit", () => childPids.delete(child.pid));
}

function safeRead(p) {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return null;
  }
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
      const resp = await fetch(url);
      if (resp.ok) return;
    } catch {
      // not up yet
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

// On Windows, .cmd shims (npm/npx) can't be spawned by their bare path (Node
// EINVAL) and Node 24's shell:true can't launch them either. Spawning through
// cmd.exe with the full argv list (not a flattened string) preserves args.
// python spawns directly for a clean process tree.
function spawnCmd(cmd, args, opts) {
  if (IS_WIN && /\.(cmd|exe)$/i.test(cmd)) {
    return spawn(
      process.env.COMSPEC || "cmd.exe",
      ["/d", "/s", "/c", cmd, ...args],
      { windowsHide: true, ...opts },
    );
  }
  return spawn(cmd, args, { windowsHide: true, ...opts });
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
      child.kill("SIGTERM");
    } catch {
      /* already gone */
    }
  }
  await waitForExit(child, 15_000);
}

// Delete only what this run created, and only after children have exited (so the
// SQLite/uvicorn file handles are released and the Windows lock is free). Every
// failure is collected and rethrown so the runner can fail the suite rather than
// silently swallowing a cleanup error.
function cleanupGenerated() {
  const failures = [];
  if (generatedDb) {
    for (const suffix of ["", "-wal", "-shm"]) {
      const p = `${dbPath}${suffix}`;
      if (existsSync(p)) {
        try {
          rmSync(p, { force: true });
        } catch (err) {
          failures.push(`${p}: ${err.message}`);
        }
      }
    }
  }
  if (envFileOwned) {
    if (existsSync(envFilePath)) {
      try {
        rmSync(envFilePath, { force: true });
      } catch (err) {
        failures.push(`${envFilePath}: ${err.message}`);
      }
    }
  } else if (envFilePrior !== null) {
    try {
      writeFileSync(envFilePath, envFilePrior);
    } catch (err) {
      failures.push(`restore ${envFilePath}: ${err.message}`);
    }
  }
  if (failures.length > 0) {
    throw new Error(`cleanup failed: ${failures.join("; ")}`);
  }
}

async function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;

  const children = [...childPids.values()];
  await Promise.all(children.map((child) => stopChild(child)));

  try {
    cleanupGenerated();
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

  if (generatedDb && existsSync(dbPath)) rmSync(dbPath, { force: true });

  writeFileSync(
    envFilePath,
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

  const backend = spawnCmd(
    "python",
    ["-m", "uvicorn", "api.main:app", "--host", "127.0.0.1", "--port", String(apiPort)],
    { cwd: repoRoot, env: apiEnv, stdio: "inherit" },
  );

  const npmCmd = IS_WIN ? "npm.cmd" : "npm";
  const web = spawnCmd(
    npmCmd,
    ["run", "dev", "--", "-p", String(webPort)],
    {
      cwd: webDir,
      env: {
        ...process.env,
        PORT: String(webPort),
        NEXT_API_PROXY_TARGET: `http://127.0.0.1:${apiPort}`,
      },
      stdio: "inherit",
    },
  );

  for (const child of [backend, web]) {
    trackChild(child);
    onUnexpectedExit(child);
  }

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

    // Next's dev server compiles on first request, so the backend is usually
    // healthy well before the web server is. Waiting here keeps the first
    // page.goto from racing a still-booting web server (ERR_CONNECTION_REFUSED
    // on 127.0.0.1:webPort). waitFor rejects on connect errors and non-OK
    // responses, so compilation and 5xx keep polling until HTTP success.
    const webBase = `http://127.0.0.1:${webPort}`;
    await waitFor(`${webBase}/`, 60_000);
    console.log(`[e2e] web-ready ${webBase}`);

    // Delegate to Playwright with the picked ports.
    const npxCmd = IS_WIN ? "npx.cmd" : "npx";
    const pw = spawnCmd(
      npxCmd,
      ["playwright", "test", ...process.argv.slice(2)],
      {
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
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, "/")}`).href) {
  main();
}

import { test } from "node:test";
import assert from "node:assert/strict";

// Pure-function tests for the E2E runner lifecycle. servers.mjs guards its
// main() behind a direct-invocation check, so importing it here never spins up
// servers. The full process lifecycle is covered by the E2E suite leak checks.
const { serverExitCode } = await import("./servers.mjs");

test("clean code-0 server exit is a failure", () => {
  assert.equal(serverExitCode(0), 1);
});

test("null exit code (signal kill) is a failure", () => {
  assert.equal(serverExitCode(null), 1);
});

test("real non-zero exit code is preserved", () => {
  assert.equal(serverExitCode(2), 2);
  assert.equal(serverExitCode(137), 137);
});

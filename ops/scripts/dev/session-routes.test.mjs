import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { SESSION_ROUTES_FILE, appendSessionRoute, currentSessionId } from "./session-routes.mjs";

test("currentSessionId accepts DSH session ids only", () => {
  assert.equal(currentSessionId({ DSH_SESSION_ID: "session-abcdefgh-1234" }), "session-abcdefgh-1234");
  assert.equal(currentSessionId({ TRACK_WEBHOOK_SESSION: "session-zzzzzzzz-1" }), "session-zzzzzzzz-1");
  assert.equal(currentSessionId({ DSH_SESSION_ID: "not-a-session" }), "");
  assert.equal(currentSessionId({}), "");
});

test("appendSessionRoute writes the routing record with the current session id", () => {
  const dir = mkdtempSync(join(tmpdir(), "session-routes-"));
  try {
    const ok = appendSessionRoute(
      dir,
      { kind: "pr", pr: 1497, branch: "feat/x", sha: "abc" },
      { DSH_SESSION_ID: "session-abcdefgh-1234" },
    );
    assert.equal(ok, true);
    const lines = readFileSync(join(dir, SESSION_ROUTES_FILE), "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    const record = JSON.parse(lines[0]);
    assert.equal(record.sessionId, "session-abcdefgh-1234");
    assert.equal(record.pr, 1497);
    assert.equal(record.branch, "feat/x");
    assert.ok(record.at);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("appendSessionRoute is a no-op without a validated session id", () => {
  const dir = mkdtempSync(join(tmpdir(), "session-routes-"));
  try {
    assert.equal(appendSessionRoute(dir, { kind: "pr", pr: 1 }, {}), false);
    assert.equal(existsSync(join(dir, SESSION_ROUTES_FILE)), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

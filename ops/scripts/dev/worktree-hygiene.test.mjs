import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { parseWorktrees, classifyWorktree, isStaleStash } from "./worktree-hygiene.mjs";

test("parseWorktrees extracts path/head/branch and detached flag", () => {
  const porcelain = [
    "worktree /repo/main",
    "HEAD abc123",
    "branch refs/heads/main",
    "",
    "worktree /repo/feat",
    "HEAD def456",
    "branch refs/heads/feat/x",
    "",
    "worktree /repo/det",
    "HEAD 789abc",
    "detached",
    "",
  ].join("\n");
  const wts = parseWorktrees(porcelain);
  assert.equal(wts.length, 3);
  assert.deepEqual(wts[0], { path: "/repo/main", head: "abc123", branch: "main", detached: false });
  assert.equal(wts[1].branch, "feat/x");
  assert.equal(wts[2].detached, true);
  assert.equal(wts[2].branch, null);
});

test("classifyWorktree: merged+clean is the only safe-remove", () => {
  assert.equal(classifyWorktree({ merged: true, dirty: false, detached: false }), "safe-remove");
  assert.equal(classifyWorktree({ merged: true, dirty: true, detached: false }), "keep-dirty");
  assert.equal(classifyWorktree({ merged: false, dirty: false, detached: false }), "keep-unmerged");
  assert.equal(classifyWorktree({ merged: true, dirty: false, detached: true }), "keep-detached");
});

test("classifyWorktree: primary worktree is never safe-remove (P2 #575)", () => {
  assert.equal(classifyWorktree({ merged: true, dirty: false, detached: false, primary: true }), "keep-primary");
  assert.equal(classifyWorktree({ merged: true, dirty: true, detached: false, primary: true }), "keep-primary");
});

test("isStaleStash respects the 30-day boundary", () => {
  const now = 1_000_000_000_000;
  assert.equal(isStaleStash(now - 31 * 86400_000, now), true);
  assert.equal(isStaleStash(now - 29 * 86400_000, now), false);
});

test("script performs no deletion (read-only guard)", () => {
  const src = readFileSync(new URL("./worktree-hygiene.mjs", import.meta.url), "utf8");
  for (const forbidden of [
    "worktree remove",
    "branch -d",
    "branch -D",
    "stash drop",
    "stash clear",
    "rmSync",
    "rm -rf",
  ]) {
    assert.ok(!src.includes(forbidden), `must not contain deletion: ${forbidden}`);
  }
});

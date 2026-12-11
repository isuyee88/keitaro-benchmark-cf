import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { ackEvent, appendEvent } from "./agent-inbox.mjs";
import { applyRound, reduceRound, renderRound } from "./issue-round.mjs";

const repo = "isuyee88/keitaro-benchmark-cf";
const old = "a".repeat(40);
const head = "b".repeat(40);
const merge = "c".repeat(40);
const state = {
  schema: 1,
  round: 3,
  release: { status: "success" },
  tasks: [
    { id: "pending", category: "交付", status: "todo", summary: "next" },
    { id: "work", category: "交付", status: "in_progress", pr: 123, summary: "work" },
  ],
};
const event = (id, kind, fields = {}) => ({
  id,
  kind,
  repo,
  at: `2026-12-11T00:00:${String(id).padStart(2, "0")}Z`,
  ...fields,
});
const pr = (id, headSha, fields) => event(id, "pull_request", { pr: 123, headSha, action: "synchronize", ...fields });
const ci = (id, sha, attempt, fields) => event(id, "ci", { sha, runId: 42, attempt, workflow: "ci", ...fields });
const merged = pr(5, head, { action: "closed", merged: true, mergeSha: merge });

test("duplicate delivery, late old head and late old attempts keep the latest facts", () => {
  const jobs = [{ name: "extra", conclusion: "failure" }];
  const current = ci(4, head, 2, { jobs, conclusion: "success", delivery: "same" });
  const round = reduceRound(state, [
    pr(1, old),
    pr(2, head),
    current,
    { ...current, id: 9, jobs: [] },
    ci(8, head, 1, { jobs: [] }),
    ci(7, old, 3, { jobs: [] }),
    pr(1, old, { id: 10 }),
  ]);
  const report = renderRound(round);
  assert.match(report, /attempt 2/);
  assert.match(report, /extra.*FAILURE/);
  assert.match(report, /checks incomplete/);
  assert.doesNotMatch(report, /attempt [13]/);
  assert.deepEqual(reduceRound(round, [current]), round);
});

test("closed PR and workflow success cannot certify merge or deployment", () => {
  const deploy = event(6, "deploy", { sha: merge, workflow: "deploy", runId: 43, attempt: 1, conclusion: "success" });
  const closed = pr(5, head, { action: "closed", merged: false, mergeSha: merge });
  assert.match(renderRound(reduceRound(state, [closed, deploy])), /closed without merge/);
  assert.match(renderRound(reduceRound(state, [merged, deploy])), /deployment evidence pending/);
});

test("release and business acceptance each require matching evidence", () => {
  const release = {
    mergeSha: merge,
    tag: `gh-${merge}`,
    version: "version",
    releaseId: "receipt",
    evidenceMode: "bypass",
    active: true,
    health: true,
  };
  const receipt = event(7, "release-receipt", { source: "round-evidence", ...release });
  const report = (events) => renderRound(reduceRound(state, [merged, ...events]));
  assert.match(report([{ ...receipt, repo: "other/repo" }]), /deployment evidence pending/);
  assert.match(report([{ ...receipt, health: false }]), /deployment evidence pending/);
  assert.match(report([receipt]), /deployment verified.*bypass/);
  assert.match(report([receipt]), /business evidence pending/);
  const business = event(8, "business-evidence", {
    source: "round-evidence",
    taskId: "work",
    baseline: merge,
    date: "2026-12-11",
    observation: "client first hop",
    samples: { cold: 5, warm: 5 },
    ok: true,
  });
  assert.match(report([receipt, business]), /business verified/);
});

test("atomic snapshot is recoverable after TODO write failure and keeps inbox acknowledgments independent", (t) => {
  const root = mkdtempSync(join(tmpdir(), "issue-round-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, ".gstack", "issue-round");
  mkdirSync(directory, { recursive: true });
  const snapshot = join(directory, "round-state.json");
  const todo = join(directory, "TODO.md");
  writeFileSync(snapshot, JSON.stringify(state));
  mkdirSync(todo);
  const local = event(2, "work", { source: "local", stage: "work", ok: false, summary: "failure" });
  const id = appendEvent({ ...local, id: "local-failure" }, root);
  ackEvent(id, root);
  assert.throws(() => applyRound({ root }));
  assert.match(readFileSync(snapshot, "utf8"), /local-failure/);
  rmSync(todo, { recursive: true });
  applyRound({ root });
  const failed = readFileSync(todo, "utf8");
  assert.ok(failed.indexOf("work") < failed.indexOf("pending"));
  const repaired = event(3, "work", { source: "local", stage: "work", ok: true, summary: "recovered" });
  appendEvent({ ...repaired, id: "local-success" }, root);
  applyRound({ root });
  const recovered = readFileSync(todo, "utf8");
  assert.match(recovered, /recovered/);
  assert.ok(recovered.indexOf("pending") < recovered.indexOf("work"));
  applyRound({ root });
  assert.equal(readFileSync(todo, "utf8"), recovered);
});

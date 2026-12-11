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
    { id: "work", category: "交付", status: "in_progress", pr: 123, headSha: head, summary: "work" },
  ],
};
const event = (id, kind, fields = {}) => ({
  id,
  kind,
  repo,
  project: "track",
  pr: 123,
  sha: head,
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
    version: "153b6fa1-06df-43ba-a8a1-55c044912f8a",
    deploymentId: "dc1daa30-3418-42c1-ba14-5b6bb51392de",
    releaseId: "2b3469b2-36a6-4b3c-ac05-de35e047a76d",
    evidenceMode: "bypass",
    active: true,
    health: true,
    activePercentage: 100,
    strictReaderFloor: false,
    scope: "client health and platform authority",
    samples: { health: 1, version: 1, deployment: 1 },
  };
  const receipt = event(7, "release-receipt", { source: "round-evidence", ...release });
  const report = (events) => renderRound(reduceRound(state, [merged, ...events]));
  assert.match(report([{ ...receipt, repo: "other/repo" }]), /deployment evidence pending/);
  assert.match(report([{ ...receipt, health: false }]), /deployment evidence pending/);
  assert.match(report([receipt]), /deployment evidence imported.*bypass/);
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
  assert.match(report([receipt, business]), /business evidence imported · reported passed/);
  assert.doesNotMatch(report([receipt, business]), /deployment verified|business verified/);
});

test("read-only deployment recheck keeps the original failed run and business acceptance pending", () => {
  const failedDeploy = event(9, "deploy", {
    sha: merge,
    workflow: "deploy",
    runId: 48811873134,
    attempt: 1,
    conclusion: "failure",
    jobs: [{ name: "deploy", conclusion: "failure", updatedAt: "2026-12-11T15:47:38.868Z" }],
  });
  const observation = event(10, "deployment-observation", {
    source: "round-evidence",
    baseline: merge,
    runId: 48811873134,
    originalConclusion: "failure",
    attempt: 1,
    version: "153b6fa1-06df-43ba-a8a1-55c044912f8a",
    deploymentId: "dc1daa30-3418-42c1-ba14-5b6bb51392de",
    releaseId: "2b3469b2-36a6-4b3c-ac05-de35e047a76d",
    evidenceMode: "bypass",
    tag: `gh-${merge}`,
    active: true,
    activePercentage: 100,
    health: true,
    scope: "client health plus Cloudflare deployment/version authority, read-only",
    samples: { health: 1, deployment: 1, version: 1 },
    ok: true,
    strictReaderFloor: false,
    businessAcceptance: "pending",
  });
  const report = renderRound(reduceRound(state, [merged, failedDeploy, observation]));
  assert.match(report, /deploy run 48811873134 attempt 1 · workflow failure/);
  assert.match(report, /original workflow failure retained · readonly_reverified/);
  assert.match(report, /strict reader floor not verified/);
  assert.match(report, /business evidence pending/);
  assert.doesNotMatch(report, /business verified/);
  assert.match(renderRound(reduceRound(state, [merged, observation])), /original workflow failure not linked/);
  const contradictory = reduceRound(state, [merged, { ...observation, strictReaderFloor: true }]);
  assert.equal(Object.keys(contradictory.observations.deploymentObservations).length, 0);
  for (const fields of [{ workflow: "ci", kind: "ci" }, { conclusion: "cancelled" }]) {
    const unlinked = renderRound(reduceRound(state, [merged, { ...failedDeploy, ...fields }, observation]));
    assert.match(unlinked, /original workflow failure not linked/);
    assert.doesNotMatch(unlinked, /original workflow failure retained/);
  }
  const rerun = { ...failedDeploy, id: 12, at: event(12, "deploy").at, attempt: 2, conclusion: "success", jobs: [] };
  assert.match(
    renderRound(reduceRound(state, [merged, failedDeploy, observation, rerun])),
    /original workflow failure retained/,
  );
});

test("interrupted local jobs remain unknown and do not outrank assertions", () => {
  const interrupted = event(11, "tests", {
    source: "local",
    taskId: "work",
    status: "interrupted",
    ok: null,
    summary: "interrupted before final summary (exit=-1)",
  });
  const failed = event(12, "tests", {
    source: "local",
    taskId: "pending",
    sha: undefined,
    status: "failed",
    ok: false,
    summary: "assertion failed",
  });
  const report = renderRound(reduceRound(state, [interrupted, failed]));
  assert.ok(report.indexOf("pending") < report.indexOf("work"));
  assert.match(report, /interrupted\/unknown/);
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

test("frozen task head rejects delayed ancestors and replays same-second head chains", () => {
  const frozen = { ...state, tasks: [{ ...state.tasks[1], headSha: merge }] };
  const late = pr(20, head, { previousHeadSha: old });
  assert.equal(reduceRound(frozen, [late]).observations.prs[123]?.headSha ?? merge, merge);
  const initial = { ...state, tasks: [{ ...state.tasks[1], headSha: old }] };
  const second = pr(21, merge, { previousHeadSha: head });
  const first = pr(22, head, { previousHeadSha: old, at: second.at });
  const deferred = reduceRound(initial, [second]);
  assert.ok(!deferred.processed.includes("21"));
  const replayed = reduceRound(deferred, [second, first]);
  assert.equal(replayed.observations.prs[123].headSha, merge);
  assert.ok(replayed.processed.includes("21"));
});

test("partial reruns inherit untouched jobs and retain original failures", () => {
  const first = ci(20, head, 1, {
    jobs: [
      { name: "unit", conclusion: "failure" },
      { name: "ops", conclusion: "success" },
      { name: "extra", conclusion: "failure" },
    ],
    conclusion: "failure",
  });
  const next = ci(21, head, 2, { jobs: [{ name: "unit", conclusion: "success" }], conclusion: "success" });
  const result = reduceRound(state, [first, next, { ...first, id: 22, at: event(22).at }]);
  const run = Object.values(result.observations.runs)[0];
  assert.equal(run.jobs[JSON.stringify("ops")].conclusion, "success");
  assert.equal(run.jobs[JSON.stringify("unit")].conclusion, "success");
  assert.match(renderRound(result), /extra.*FAILURE/);
  assert.ok(
    Object.values(result.observations.runHistory).some((r) => r.attempt === 1 && r.summary?.conclusion === "failure"),
  );
});

test("local checks keep failures across interruptions and reject wrong project or PR", () => {
  const base = { ...state, project: "track", tasks: [{ ...state.tasks[1], headSha: head }] };
  const failed = event(20, "tests", {
    source: "local",
    project: "track",
    pr: 123,
    taskId: "work",
    sha: head,
    stage: "test",
    status: "failed",
    ok: false,
    summary: "unit assertion failed",
  });
  const interrupted = { ...failed, id: 21, at: event(21).at, status: "interrupted", ok: null };
  const lint = { ...failed, id: 22, at: event(22).at, stage: "lint", status: "passed", ok: true };
  const result = reduceRound(base, [failed, interrupted, lint]);
  assert.match(renderRound(result), /## Failures/);
  assert.match(renderRound(result), /interrupted\/unknown/);
  assert.match(renderRound(result), /unit assertion failed/);
  for (const wrong of [{ project: "other" }, { pr: 124 }, { status: "passed", ok: false }]) {
    const rejected = reduceRound(base, [{ ...failed, ...wrong }]);
    assert.equal(Object.keys(rejected.observations.local).length, 0);
  }
});

test("imported records cannot certify deployment or business acceptance", () => {
  const receipt = event(20, "release-receipt", {
    source: "round-evidence",
    mergeSha: merge,
    tag: `gh-${merge}`,
    version: "x",
    releaseId: "y",
    evidenceMode: "bypass",
    active: true,
    health: true,
  });
  const business = event(21, "business-evidence", {
    source: "round-evidence",
    taskId: "work",
    baseline: merge,
    date: "2026-12-11",
    observation: "client",
    samples: { total: 1 },
    ok: true,
  });
  const result = reduceRound(state, [merged, receipt, business]);
  assert.equal(Object.keys(result.observations.receipts).length, 0);
  assert.equal(Object.keys(result.observations.business).length, 0);
  assert.doesNotMatch(renderRound(result), /deployment verified|business verified/);
});

test("late first-attempt jobs fill inherited checks without replacing rerun results", () => {
  const second = ci(22, head, 2, { jobs: [{ name: "unit", conclusion: "success" }] });
  const late = ci(23, head, 1, {
    jobs: [
      { name: "unit", conclusion: "failure" },
      { name: "ops", conclusion: "success" },
    ],
  });
  const result = reduceRound(reduceRound(state, [second]), [late]);
  const jobs = Object.values(result.observations.runs)[0].jobs;
  assert.equal(jobs[JSON.stringify("ops")]?.conclusion, "success");
  assert.equal(jobs[JSON.stringify("unit")].conclusion, "success");
});

test("late assertion remains visible after an already observed interruption", () => {
  const fields = { source: "local", taskId: "work", stage: "test" };
  const interrupted = event(22, "tests", { ...fields, status: "interrupted", ok: null });
  const failed = event(21, "tests", { ...fields, status: "failed", ok: false, summary: "late assertion" });
  const report = renderRound(reduceRound(reduceRound(state, [interrupted]), [failed]));
  assert.match(report, /## Failures/);
  assert.match(report, /interrupted\/unknown/);
  assert.match(report, /late assertion/);
});

test("late inherited failure survives subsequent rerun summary updates", () => {
  const second = ci(22, head, 2, { jobs: [{ name: "unit", conclusion: "success" }] });
  const late = ci(23, head, 1, { jobs: [{ name: "extra", conclusion: "failure" }] });
  const summary = ci(24, head, 2, { conclusion: "success" });
  const result = reduceRound(reduceRound(reduceRound(state, [second]), [late]), [summary]);
  assert.match(renderRound(result), /extra.*FAILURE/);
});

test("updating the authored head invalidates older projected PR identity", () => {
  const initial = { ...state, tasks: [{ ...state.tasks[1], headSha: old }] };
  const projected = reduceRound(initial, [pr(20, head, { previousHeadSha: old })]);
  const frozen = { ...projected, tasks: [{ ...projected.tasks[0], headSha: merge }] };
  assert.doesNotMatch(renderRound(frozen), new RegExp(`head ${head}`));
  const result = reduceRound(frozen, [pr(21, head, { action: "closed", merged: false })]);
  assert.doesNotMatch(renderRound(result), /closed without merge/);
  assert.match(renderRound(result), new RegExp(`head ${merge}`));
});

test("same-second contradictory PR states remain unknown until reconciled", () => {
  const closed = pr(20, head, { action: "closed", merged: false });
  const reopened = pr(21, head, { action: "reopened", at: closed.at });
  for (const events of [
    [closed, reopened],
    [reopened, closed],
  ]) {
    const report = renderRound(reduceRound(state, events));
    assert.match(report, /PR state conflict/);
    assert.doesNotMatch(report, /closed without merge/);
  }
});

test("business samples require a real cold or warm sample and quarantine invalid prior imports", () => {
  const business = event(30, "business-evidence", {
    source: "round-evidence",
    taskId: "work",
    baseline: merge,
    date: "2026-12-11",
    observation: "client",
    samples: { cold: 0, warm: 0, total: 1 },
    groupingReasons: { cold: "N/A", warm: "N/A" },
    ok: true,
  });
  const result = reduceRound(state, [business]);
  assert.equal(Object.keys(result.observations.business).length, 0);
  const prior = { ...state, observations: { business: { invalid: business } } };
  const next = reduceRound(prior, []);
  assert.equal(Object.keys(next.observations.business).length, 0);
  assert.equal(Object.keys(next.observations.rejectedEvidence).length, 1);
});

test("late completed job wins same-time queued inherited job", () => {
  const queued = ci(31, head, 1, { jobs: [{ name: "extra", status: "queued" }] });
  const next = ci(32, head, 2, { jobs: [{ name: "unit", conclusion: "success" }] });
  const completed = { ...queued, id: 33, jobs: [{ name: "extra", conclusion: "failure" }] };
  const result = reduceRound(reduceRound(reduceRound(state, [queued]), [next]), [completed]);
  assert.match(renderRound(result), /extra.*FAILURE/);
});

test("refreshing authored head to observed head preserves merged identity", () => {
  const initial = { ...state, tasks: [{ ...state.tasks[1], headSha: old }] };
  const events = [pr(31, head, { previousHeadSha: old }), { ...merged, at: event(32).at }];
  const observed = reduceRound(initial, events);
  const refreshed = { ...observed, tasks: [{ ...observed.tasks[0], headSha: head }] };
  const result = reduceRound(refreshed, events);
  assert.match(renderRound(result), new RegExp(`PR #123 merged.*merge ${merge}`));
});

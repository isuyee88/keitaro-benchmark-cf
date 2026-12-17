import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  evaluateAutoMerge,
  isDocsOnlyFiles,
  isRetryableMergeError,
  normalizeMergeState,
} from "../../../.github/scripts/pr-auto-merge-gate.mjs";

const GATE_SCRIPT = fileURLToPath(new URL("../../../.github/scripts/pr-auto-merge-gate.mjs", import.meta.url));

const REPO = "isuyee88/keitaro-benchmark-cf";
const basePr = {
  number: 1598,
  state: "open",
  draft: false,
  mergeable: true,
  mergeable_state: "clean",
  base: { ref: "main" },
  head: { sha: "abc123", repo: { full_name: REPO } },
  labels: [],
};
const baseRun = { event: "pull_request", head_sha: "abc123", conclusion: "success" };

const allSuccessJobs = [
  { name: "detect changes", conclusion: "success" },
  { name: "lint + typecheck", conclusion: "success" },
  { name: "unit (vitest)", conclusion: "success" },
  { name: "ops release-gate self-tests", conclusion: "success" },
  { name: "unit (qa receiver)", conclusion: "success" },
  { name: "cloudflare-ops + bundle", conclusion: "success" },
  { name: "ci summary gate", conclusion: "success" },
];

const evaluate = (overrides = {}) =>
  evaluateAutoMerge({
    workflowRun: baseRun,
    jobs: allSuccessJobs,
    pr: basePr,
    prFiles: [{ filename: "web/src/App.tsx" }],
    repoFullName: REPO,
    ...overrides,
  });

test("allows merge when all blocking gates succeed even if non-blocking perf-gate failed", () => {
  const res = evaluate({
    workflowRun: { ...baseRun, conclusion: "failure" },
    jobs: [
      ...allSuccessJobs,
      { name: "perf gate (302 P95 <200ms & cache-hit >=99.5%, blocking)", conclusion: "failure" },
    ],
  });
  assert.equal(res.allow, true);
  assert.equal(res.action, "merge");
});

test("blocks false-success when a code blocking job is skipped on non-doc PR", () => {
  const jobs = allSuccessJobs.map((j) => (j.name === "unit (vitest)" ? { ...j, conclusion: "skipped" } : j));
  const res = evaluate({ jobs });
  assert.equal(res.allow, false);
  assert.equal(res.skip, false);
  assert.equal(res.action, "block");
  assert.match(res.reason, /false-success guard/);
});

test("allows docs-only PR when code blocking jobs are skipped and quality+summary succeed", () => {
  const jobs = allSuccessJobs.map((j) =>
    ["detect changes", "lint + typecheck", "ci summary gate"].includes(j.name) ? j : { ...j, conclusion: "skipped" },
  );
  const res = evaluate({ jobs, prFiles: [{ filename: "docs/README.md" }] });
  assert.equal(res.allow, true);
  assert.equal(res.action, "merge");
});

test("skips draft, fork, or hold-labeled PRs safely", () => {
  assert.equal(evaluate({ pr: { ...basePr, draft: true } }).skip, true);
  assert.equal(
    evaluate({ pr: { ...basePr, head: { ...basePr.head, repo: { full_name: "someone/fork" } } } }).skip,
    true,
  );
  assert.equal(evaluate({ pr: { ...basePr, labels: [{ name: "do-not-merge" }] } }).skip, true);
  assert.equal(evaluate({ pr: { ...basePr, state: "closed" } }).skip, true);
});

test("BEHIND with all blocking gates green requests update-branch instead of a doomed merge", () => {
  // 2026-12-17 run 50041484783：strict=true 下 gate allow=true 但 head branch is not up to date。
  const res = evaluate({
    pr: { ...basePr, mergeable_state: "behind" },
    workflowRun: { ...baseRun, conclusion: "failure" },
  });
  assert.equal(res.allow, false);
  assert.equal(res.skip, false);
  assert.equal(res.action, "update-branch");
  assert.equal(res.mergeState, "BEHIND");
  assert.match(res.reason, /behind main/);
});

test("BEHIND is NOT self-healed when a blocking gate failed (gate decides first, fail-closed)", () => {
  const jobs = allSuccessJobs.map((j) => (j.name === "unit (vitest)" ? { ...j, conclusion: "failure" } : j));
  const res = evaluate({ jobs, pr: { ...basePr, mergeable_state: "behind" } });
  assert.equal(res.allow, false);
  assert.equal(res.action, "block");
  assert.match(res.reason, /blocking\/unknown failed/);
});

test("DIRTY/conflicting, BLOCKED, draft-state and unknown merge states fail closed", () => {
  for (const [patch, pattern] of [
    [{ mergeable_state: "dirty" }, /merge conflicts/],
    [{ mergeable: false, mergeable_state: "dirty" }, /merge conflicts/],
    [{ mergeable_state: "blocked" }, /branch protection/],
    [{ mergeable_state: "unknown" }, /not proven/],
    [{ mergeable_state: undefined, mergeable: undefined }, /not proven/],
  ]) {
    const res = evaluate({ pr: { ...basePr, ...patch } });
    assert.equal(res.allow, false, JSON.stringify(patch));
    assert.equal(res.action, "block", JSON.stringify(patch));
    assert.match(res.reason, pattern);
  }
});

test("UNSTABLE (only non-required checks failed) remains mergeable after blocking gates pass", () => {
  const res = evaluate({ pr: { ...basePr, mergeable_state: "unstable" } });
  assert.equal(res.allow, true);
  assert.equal(res.action, "merge");
});

test("normalizeMergeState accepts REST lowercase, GraphQL enum, and fails closed on unknown", () => {
  assert.equal(normalizeMergeState({ mergeable_state: "behind" }), "BEHIND");
  assert.equal(normalizeMergeState({ mergeStateStatus: "BEHIND" }), "BEHIND");
  assert.equal(normalizeMergeState({ mergeable: "CONFLICTING" }), "DIRTY");
  assert.equal(normalizeMergeState({ mergeable: true }), "UNKNOWN");
  assert.equal(normalizeMergeState(null), "UNKNOWN");
});

test("dispatched CI run is only accepted for post-update revalidation, not for the initial trigger", () => {
  const dispatchedRun = { event: "workflow_dispatch", head_sha: "abc123", conclusion: "success" };
  const initial = evaluate({ workflowRun: dispatchedRun });
  assert.equal(initial.skip, true);
  assert.equal(initial.allow, false);
  const revalidation = evaluate({ workflowRun: dispatchedRun, allowDispatchedRun: true });
  assert.equal(revalidation.allow, true);
  assert.equal(revalidation.action, "merge");
  // 复验 run 仍必须对应当前 PR head，且阻塞门禁仍逐项校验。
  const stale = evaluate({
    workflowRun: { ...dispatchedRun, head_sha: "old-sha" },
    allowDispatchedRun: true,
  });
  assert.equal(stale.skip, true);
  const failed = evaluate({
    workflowRun: dispatchedRun,
    allowDispatchedRun: true,
    jobs: allSuccessJobs.map((j) => (j.name === "cloudflare-ops + bundle" ? { ...j, conclusion: "failure" } : j)),
  });
  assert.equal(failed.allow, false);
  assert.equal(failed.action, "block");
});

test("isRetryableMergeError only matches main-advance/merge-race errors", () => {
  assert.equal(
    isRetryableMergeError(
      "X Pull request isuyee88/keitaro-benchmark-cf#1668 is not mergeable: the head branch is not up to date with the base branch.",
    ),
    true,
  );
  assert.equal(isRetryableMergeError("Base branch was modified. Review and try the merge again."), true);
  assert.equal(isRetryableMergeError("Resource not accessible by integration"), false);
  assert.equal(isRetryableMergeError(""), false);
});

test("isDocsOnlyFiles stays conservative for empty/mixed lists", () => {
  assert.equal(isDocsOnlyFiles([]), false);
  assert.equal(isDocsOnlyFiles([{ filename: "docs/a.md" }, { filename: "src/app.ts" }]), false);
  assert.equal(isDocsOnlyFiles([{ filename: "docs/a.md" }]), true);
});

test("CLI file mode handles large PR payloads (>300 KiB) without argv overflow (#1645)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-auto-merge-gate-"));
  try {
    const bigPatch = "@@ -1,1 +1,100 @@\n" + "+const line = 'x'.repeat(80);\n".repeat(120);
    const largeFiles = Array.from({ length: 120 }, (_, i) => ({
      filename: `web/src/pages/module-${i}.tsx`,
      patch: bigPatch,
    }));
    const filesJson = JSON.stringify(largeFiles);
    assert.ok(Buffer.byteLength(filesJson, "utf8") > 300 * 1024, "fixture must exceed Linux 128 KiB MAX_ARG_STRLEN");

    const prFile = join(dir, "pr.json");
    const filesFile = join(dir, "files.json");
    const jobsFile = join(dir, "jobs.json");
    writeFileSync(prFile, JSON.stringify(basePr));
    writeFileSync(filesFile, filesJson);
    writeFileSync(jobsFile, JSON.stringify(allSuccessJobs));

    const stdout = execFileSync(
      process.execPath,
      [GATE_SCRIPT, "--jobs-file", jobsFile, "--pr-file", prFile, "--files-file", filesFile],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          HEAD_SHA: baseRun.head_sha,
          RUN_CONCLUSION: baseRun.conclusion,
          REPO,
        },
      },
    );
    const decision = JSON.parse(stdout);
    assert.equal(decision.allow, true);
    assert.equal(decision.skip, false);
    assert.equal(decision.action, "merge");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI file mode preserves fail-closed exit code 1 when blocking job is skipped on large PR (#1645)", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-auto-merge-gate-"));
  try {
    const prFile = join(dir, "pr.json");
    const filesFile = join(dir, "files.json");
    const jobsFile = join(dir, "jobs.json");
    const skippedJobs = allSuccessJobs.map((j) => (j.name === "unit (vitest)" ? { ...j, conclusion: "skipped" } : j));
    writeFileSync(prFile, JSON.stringify(basePr));
    writeFileSync(filesFile, JSON.stringify([{ filename: "web/src/App.tsx", patch: "x".repeat(200_000) }]));
    writeFileSync(jobsFile, JSON.stringify(skippedJobs));

    let exitCode = 0;
    let stdout = "";
    try {
      execFileSync(
        process.execPath,
        [GATE_SCRIPT, "--jobs-file", jobsFile, "--pr-file", prFile, "--files-file", filesFile],
        {
          encoding: "utf8",
          env: {
            ...process.env,
            HEAD_SHA: baseRun.head_sha,
            RUN_CONCLUSION: baseRun.conclusion,
            REPO,
          },
        },
      );
    } catch (err) {
      exitCode = err.status ?? -1;
      stdout = String(err.stdout ?? "");
    }
    assert.equal(exitCode, 1);
    const decision = JSON.parse(stdout);
    assert.equal(decision.allow, false);
    assert.equal(decision.skip, false);
    assert.equal(decision.action, "block");
    assert.match(decision.reason, /false-success guard/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI file mode emits action=update-branch for a BEHIND PR with green gates", () => {
  const dir = mkdtempSync(join(tmpdir(), "pr-auto-merge-gate-"));
  try {
    const prFile = join(dir, "pr.json");
    const filesFile = join(dir, "files.json");
    const jobsFile = join(dir, "jobs.json");
    writeFileSync(prFile, JSON.stringify({ ...basePr, mergeable_state: "behind" }));
    writeFileSync(filesFile, JSON.stringify([{ filename: "web/src/App.tsx" }]));
    writeFileSync(jobsFile, JSON.stringify(allSuccessJobs));

    let exitCode = 0;
    let stdout = "";
    try {
      execFileSync(
        process.execPath,
        [GATE_SCRIPT, "--jobs-file", jobsFile, "--pr-file", prFile, "--files-file", filesFile],
        {
          encoding: "utf8",
          env: { ...process.env, HEAD_SHA: baseRun.head_sha, RUN_CONCLUSION: baseRun.conclusion, REPO },
        },
      );
    } catch (err) {
      exitCode = err.status ?? -1;
      stdout = String(err.stdout ?? "");
    }
    assert.equal(exitCode, 1);
    const decision = JSON.parse(stdout);
    assert.equal(decision.allow, false);
    assert.equal(decision.skip, false);
    assert.equal(decision.action, "update-branch");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI stdin mode remains backwards compatible", () => {
  const payload = JSON.stringify({
    workflowRun: baseRun,
    jobs: allSuccessJobs,
    pr: basePr,
    prFiles: [{ filename: "web/src/App.tsx" }],
    repoFullName: REPO,
  });
  const stdout = execFileSync(process.execPath, [GATE_SCRIPT], {
    input: payload,
    encoding: "utf8",
  });
  const decision = JSON.parse(stdout);
  assert.equal(decision.allow, true);
  assert.equal(decision.action, "merge");
});

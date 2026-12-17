import assert from "node:assert/strict";
import test from "node:test";
import { DEFAULT_TIMING, runAutoMerge } from "../../../.github/scripts/pr-auto-merge-driver.mjs";

const REPO = "isuyee88/keitaro-benchmark-cf";
const INITIAL_HEAD = "a".repeat(40);
const MAIN_SHA = "b".repeat(40);
const BEHIND_MSG =
  `X Pull request ${REPO}#1598 is not mergeable: the head branch is not up to date with the base branch.\n` +
  "To have the pull request merged after all the requirements have been met, add the `--auto` flag.";

const allSuccessJobs = [
  { name: "detect changes", conclusion: "success" },
  { name: "lint + typecheck", conclusion: "success" },
  { name: "unit (vitest)", conclusion: "success" },
  { name: "ops release-gate self-tests", conclusion: "success" },
  { name: "unit (qa receiver)", conclusion: "success" },
  { name: "cloudflare-ops + bundle", conclusion: "success" },
  { name: "ci summary gate", conclusion: "success" },
];

const fastTiming = {
  ...DEFAULT_TIMING,
  pollMs: 0,
  dispatchPollMs: 0,
  mergeablePollMs: 0,
  updateAdvancePollMs: 0,
  dispatchAttempts: 6,
  completionAttempts: 6,
  mergeableAttempts: 6,
  updateAdvanceAttempts: 6,
};

const ok = (stdout = "") => ({ status: 0, stdout, stderr: "" });
const fail = (stderr, status = 1) => ({ status, stdout: "", stderr });
const json = (value) => ok(JSON.stringify(value));

function createHarness(options = {}) {
  const state = {
    prNumber: 1598,
    head: INITIAL_HEAD,
    branch: "feat/demo",
    mainSha: MAIN_SHA,
    mergeState: options.mergeState ?? "clean",
    draft: options.draft ?? false,
    fork: options.fork ?? false,
    labels: options.labels ?? [],
    closed: false,
    jobsByRun: { 777: options.initialJobs ?? allSuccessJobs },
    ciRuns: [],
    deployRuns: options.deployRuns ?? [],
    calls: [],
    updateBranchCalls: 0,
    mergeCalls: 0,
    successfulMerges: 0,
    prCiDispatches: 0,
    mainCiDispatches: 0,
    deployDispatches: 0,
    nextRunId: 1000,
    revalidationJobs: options.revalidationJobs ?? allSuccessJobs,
    revalidationConclusion: options.revalidationConclusion ?? "success",
    mainCiConclusion: options.mainCiConclusion ?? "success",
    mainCiDispatchesLimit: options.mainCiDispatchesLimit ?? null,
    mergeRaceRemaining: options.mergeRace ?? 0,
    updateBranchFails: options.updateBranchFails ?? false,
    keepBehindAfterUpdate: options.keepBehindAfterUpdate ?? false,
    delayedCompletion: options.delayedCompletion ?? 0,
    files: options.files ?? [{ filename: "web/src/App.tsx" }],
  };

  const apiPath = (args) => args.find((a) => typeof a === "string" && a.startsWith("repos/"));
  const completedRun = (run) => ({
    id: run.id,
    head_sha: run.head_sha,
    head_branch: run.head_branch,
    event: run.event,
    status: run._views >= state.delayedCompletion ? "completed" : "in_progress",
    conclusion: run._views >= state.delayedCompletion ? run._conclusion : null,
  });

  const gh = (args) => {
    state.calls.push(args);
    const path = apiPath(args) ?? "";
    const joined = args.join(" ");

    // --- gh api ---
    if (args[0] === "api") {
      if (path === `repos/${REPO}/pulls/${state.prNumber}`) {
        return json({
          number: state.prNumber,
          state: state.closed ? "closed" : "open",
          draft: state.draft,
          mergeable: state.mergeState === "dirty" ? false : true,
          mergeable_state: state.mergeState,
          base: { ref: "main" },
          head: {
            sha: state.head,
            ref: state.branch,
            repo: { full_name: state.fork ? "someone/fork" : REPO },
          },
          labels: state.labels.map((name) => ({ name })),
        });
      }
      if (path.startsWith(`repos/${REPO}/pulls/${state.prNumber}/files`)) return json([state.files]);
      if (/^repos\/[^/]+\/[^/]+\/actions\/runs\/\d+\/jobs/.test(path)) {
        const id = Number(path.match(/actions\/runs\/(\d+)\/jobs/)[1]);
        return json([{ total_count: (state.jobsByRun[id] ?? []).length, jobs: state.jobsByRun[id] ?? [] }]);
      }
      if (/^repos\/[^/]+\/[^/]+\/actions\/runs\/\d+$/.test(path)) {
        const id = Number(path.match(/actions\/runs\/(\d+)$/)[1]);
        const run = state.ciRuns.find((r) => r.id === id);
        if (!run) return fail(`run ${id} not found`);
        run._views += 1;
        return json(completedRun(run));
      }
      if (path.startsWith(`repos/${REPO}/git/ref/heads/main`)) return ok(`${state.mainSha}\n`);
      const wfMatch = path.match(/^repos\/[^/]+\/[^/]+\/actions\/workflows\/([^/]+)\/runs\?(.*)$/);
      if (wfMatch) {
        const params = new URLSearchParams(wfMatch[2]);
        const event = params.get("event");
        const branch = params.get("branch");
        const pool = wfMatch[1] === "ci.yml" ? state.ciRuns : state.deployRuns;
        const runs = pool
          .filter((r) => (!branch || r.head_branch === branch) && (!event || r.event === event))
          .map((r) => ({ ...r, ...(r._conclusion !== undefined ? completedRun(r) : {}) }));
        return json({ total_count: runs.length, workflow_runs: runs });
      }
      return fail(`unexpected gh api: ${joined}`);
    }

    // --- gh pr update-branch ---
    if (args[0] === "pr" && args[1] === "update-branch") {
      state.updateBranchCalls += 1;
      if (state.updateBranchFails) return fail("HTTP 422: Cannot update branch");
      state.head = "c".repeat(38) + String(state.updateBranchCalls).padStart(2, "0");
      state.mergeState = state.keepBehindAfterUpdate ? "behind" : "clean";
      return ok("Updated branch");
    }

    // --- gh pr merge ---
    if (args[0] === "pr" && args[1] === "merge") {
      state.mergeCalls += 1;
      const matchIndex = args.indexOf("--match-head-commit");
      const matchSha = matchIndex >= 0 ? args[matchIndex + 1] : "";
      if (state.mergeRaceRemaining > 0) {
        state.mergeRaceRemaining -= 1;
        state.mergeState = "behind";
        return fail(BEHIND_MSG);
      }
      if (matchSha !== state.head) return fail(`head mismatch: expected ${state.head}, got ${matchSha}`);
      if (state.mergeState === "behind") return fail(BEHIND_MSG);
      state.successfulMerges += 1;
      state.closed = true;
      return ok("");
    }

    // --- gh workflow run ---
    if (args[0] === "workflow" && args[1] === "run") {
      const workflow = args[2];
      const ref = args[args.indexOf("--ref") + 1];
      if (workflow === "ci.yml") {
        const id = state.nextRunId;
        state.nextRunId += 1;
        const isMain = ref === "main";
        if (isMain) {
          state.mainCiDispatches += 1;
          if (state.mainCiDispatchesLimit !== null && state.mainCiDispatches > state.mainCiDispatchesLimit) {
            return fail("main ci dispatch limit exceeded");
          }
        } else state.prCiDispatches += 1;
        state.ciRuns.push({
          id,
          head_sha: isMain ? state.mainSha : state.head,
          head_branch: ref,
          event: "workflow_dispatch",
          _views: 0,
          _conclusion: isMain ? state.mainCiConclusion : state.revalidationConclusion,
        });
        state.jobsByRun[id] = isMain ? allSuccessJobs : state.revalidationJobs;
        return ok("");
      }
      if (workflow === "deploy.yml") {
        state.deployDispatches += 1;
        state.deployRuns.push({
          id: state.nextRunId,
          head_sha: state.mainSha,
          head_branch: "main",
          event: "workflow_dispatch",
          status: "in_progress",
          conclusion: null,
        });
        state.nextRunId += 1;
        return ok("");
      }
      return fail(`unexpected workflow: ${workflow}`);
    }

    return fail(`unexpected gh invocation: ${joined}`);
  };

  return { state, gh };
}

const baseEnv = {
  REPO,
  RUN_ID: "777",
  HEAD_SHA: INITIAL_HEAD,
  RUN_CONCLUSION: "success",
  PR_HINT: "1598",
};

async function run(harness, overrides = {}) {
  const logs = [];
  const result = await runAutoMerge({
    env: { ...baseEnv, ...(overrides.env ?? {}) },
    gh: harness.gh,
    sleep: async () => {},
    log: (message) => logs.push(message),
    timing: fastTiming,
    maxAttempts: 3,
    ...overrides.options,
  });
  return { result, logs };
}

const findCall = (calls, predicate) => calls.findIndex(predicate);

test("BEHIND PR: update-branch -> explicit revalidation ci on new head -> merge -> main ci -> deploy", async () => {
  const harness = createHarness({ mergeState: "behind" });
  const { result } = await run(harness);
  const { state } = harness;
  const calls = state.calls;
  const updatedHead = "c".repeat(38) + "01";

  assert.equal(result.outcome, "merged");
  assert.equal(result.attempts, 2);
  assert.equal(result.headSha, updatedHead);
  assert.equal(state.updateBranchCalls, 1);
  assert.equal(state.successfulMerges, 1);
  assert.equal(state.prCiDispatches, 1);
  assert.equal(state.mainCiDispatches, 1);
  assert.equal(state.deployDispatches, 1);

  const updateIndex = findCall(calls, (a) => a[0] === "pr" && a[1] === "update-branch");
  const prCiIndex = findCall(
    calls,
    (a) => a[0] === "workflow" && a[1] === "run" && a[2] === "ci.yml" && a.includes("feat/demo"),
  );
  const mergeIndex = findCall(calls, (a) => a[0] === "pr" && a[1] === "merge");
  const mainCiIndex = findCall(
    calls,
    (a) => a[0] === "workflow" && a[1] === "run" && a[2] === "ci.yml" && a.includes("main"),
  );
  const deployIndex = findCall(calls, (a) => a[0] === "workflow" && a[1] === "run" && a[2] === "deploy.yml");
  assert.ok(updateIndex >= 0 && prCiIndex > updateIndex, "must dispatch revalidation ci after update-branch");
  assert.ok(mergeIndex > prCiIndex, "must not merge before revalidation ci completes");
  assert.ok(mainCiIndex > mergeIndex, "must dispatch main ci only after merge");
  assert.ok(deployIndex > mainCiIndex, "must dispatch deploy only after main ci");

  // 复验 run 必须针对 update-branch 后的新 head，并用新 run 的 jobs 重新过门禁。
  const prCiRun = state.ciRuns.find((r) => r.head_branch === "feat/demo");
  assert.equal(prCiRun.head_sha, updatedHead);
  const mergeCall = calls[mergeIndex];
  assert.equal(mergeCall[mergeCall.indexOf("--match-head-commit") + 1], updatedHead);
});

test("revalidation blocking failure stays fail-closed: no merge, no deploy", async () => {
  const failedJobs = allSuccessJobs.map((j) => (j.name === "unit (vitest)" ? { ...j, conclusion: "failure" } : j));
  const harness = createHarness({
    mergeState: "behind",
    revalidationJobs: failedJobs,
    revalidationConclusion: "failure",
  });
  await assert.rejects(() => run(harness), /Auto-merge blocked: blocking\/unknown failed/);
  const { state } = harness;
  assert.equal(state.updateBranchCalls, 1);
  assert.equal(state.mergeCalls, 0);
  assert.equal(state.successfulMerges, 0);
  assert.equal(state.mainCiDispatches, 0);
  assert.equal(state.deployDispatches, 0);
});

test("revalidation with skipped blocking job on non-docs PR also blocks", async () => {
  const skippedJobs = allSuccessJobs.map((j) =>
    j.name === "cloudflare-ops + bundle" ? { ...j, conclusion: "skipped" } : j,
  );
  const harness = createHarness({ mergeState: "behind", revalidationJobs: skippedJobs });
  await assert.rejects(() => run(harness), /Auto-merge blocked: false-success guard/);
  assert.equal(harness.state.mergeCalls, 0);
});

test("clean PR merges directly without update-branch or revalidation dispatch", async () => {
  const harness = createHarness({ mergeState: "clean" });
  const { result } = await run(harness);
  assert.equal(result.outcome, "merged");
  assert.equal(result.attempts, 1);
  assert.equal(harness.state.updateBranchCalls, 0);
  assert.equal(harness.state.prCiDispatches, 0);
  assert.equal(harness.state.successfulMerges, 1);
  assert.equal(harness.state.deployDispatches, 1);
});

test("draft / fork / hold / already-closed PRs skip without update or merge", async () => {
  for (const [options, pattern] of [
    [{ draft: true }, /draft/],
    [{ fork: true }, /fork/],
    [{ labels: ["hold"] }, /hold label/],
  ]) {
    const harness = createHarness(options);
    const { result } = await run(harness);
    assert.equal(result.outcome, "skip");
    assert.match(result.reason, pattern);
    assert.equal(harness.state.updateBranchCalls, 0);
    assert.equal(harness.state.mergeCalls, 0);
    assert.equal(harness.state.deployDispatches, 0);
  }
});

test("merged/closed PR is skipped idempotently (concurrent run cannot double-merge)", async () => {
  const harness = createHarness({ mergeState: "clean" });
  harness.state.closed = true;
  const { result } = await run(harness);
  assert.equal(result.outcome, "skip");
  assert.match(result.reason, /no open PR/);
  assert.equal(harness.state.mergeCalls, 0);
});

test("merge race (main advanced between check and merge) retries via update-branch and merges exactly once", async () => {
  const harness = createHarness({ mergeState: "clean", mergeRace: 1 });
  const { result } = await run(harness, { options: { maxAttempts: 3 } });
  const { state } = harness;
  assert.equal(result.outcome, "merged");
  assert.equal(result.attempts, 3);
  assert.equal(state.mergeCalls, 2, "one failed race attempt + one successful merge");
  assert.equal(state.successfulMerges, 1);
  assert.equal(state.updateBranchCalls, 1);
  assert.equal(state.prCiDispatches, 1);
  assert.equal(state.deployDispatches, 1);
  const mergeAttempts = state.calls.filter((a) => a[0] === "pr" && a[1] === "merge");
  assert.equal(mergeAttempts[0][mergeAttempts[0].indexOf("--match-head-commit") + 1], INITIAL_HEAD);
  assert.notEqual(mergeAttempts[1][mergeAttempts[1].indexOf("--match-head-commit") + 1], INITIAL_HEAD);
});

test("still BEHIND after max attempts fails closed (no merge, clear error)", async () => {
  const harness = createHarness({ mergeState: "behind", keepBehindAfterUpdate: true });
  await assert.rejects(() => run(harness, { options: { maxAttempts: 2 } }), /still BEHIND after 2 attempts/);
  const { state } = harness;
  assert.equal(state.updateBranchCalls, 1);
  assert.equal(state.mergeCalls, 0);
  assert.equal(state.deployDispatches, 0);
});

test("update-branch failure fails closed without attempting merge", async () => {
  const harness = createHarness({ mergeState: "behind", updateBranchFails: true });
  await assert.rejects(() => run(harness), /update-branch PR #1598 failed/);
  assert.equal(harness.state.mergeCalls, 0);
  assert.equal(harness.state.deployDispatches, 0);
});

test("main ci failure after merge blocks deploy dispatch (fail-closed deploy chain)", async () => {
  const harness = createHarness({ mergeState: "clean", mainCiConclusion: "failure" });
  await assert.rejects(() => run(harness), /main ci run .* concluded 'failure'; deploy not dispatched/);
  assert.equal(harness.state.successfulMerges, 1);
  assert.equal(harness.state.deployDispatches, 0);
});

test("waiting loop handles run that is initially in_progress before completing", async () => {
  const harness = createHarness({ mergeState: "behind", delayedCompletion: 1 });
  const { result } = await run(harness);
  assert.equal(result.outcome, "merged");
  assert.equal(harness.state.deployDispatches, 1);
});

test("duplicate exact deploy for same main SHA is not dispatched twice", async () => {
  const harness = createHarness({
    mergeState: "clean",
    deployRuns: [
      {
        id: 3000,
        head_sha: MAIN_SHA,
        head_branch: "main",
        event: "workflow_dispatch",
        status: "in_progress",
        conclusion: null,
      },
    ],
  });
  const { result } = await run(harness);
  assert.equal(result.outcome, "merged");
  assert.equal(result.deployDispatched, false);
  assert.equal(result.deployRunId, 3000);
  assert.equal(harness.state.deployDispatches, 0);
});

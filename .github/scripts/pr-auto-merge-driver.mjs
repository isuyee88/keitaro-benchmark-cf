#!/usr/bin/env node
// pr-auto-merge-driver.mjs —— PR 自动合并编排器（fail-closed + BEHIND 自愈）。
//
// 背景（2026-12-17）：
//   main 开启 required_status_checks.strict=true 后，PR 阻塞门禁全绿但分支落后 main 时，
//   `gh pr merge --squash --match-head-commit` 直接报 "head branch is not up to date with the base branch"
//   并失败（run 50041484783），PR 永久卡在 BEHIND。
//
// 设计：
//   1. 复用 `.github/scripts/pr-auto-merge-gate.mjs` 纯判定（阻塞门禁 + 防假绿 + 合并状态），任何未知/冲突/
//      受保护/门禁失败一律 fail-closed，不尝试合并。
//   2. 仅当门禁全绿且 mergeStateStatus=BEHIND 时调用 `gh pr update-branch`；GITHUB_TOKEN 的写事件不会触发
//      workflow（GitHub 递归保护），因此 update-branch 后必须显式 dispatch ci.yml 在该 PR 分支的**新 head** 上
//      复验全部阻塞门禁，复验通过后才允许合并。
//   3. 合并使用 `--match-head-commit <当前 head>`；若并发合并导致 main 在窗口内再次前进，捕获
//      "not up to date" 类错误并重新评估/更新/复验，最多 MAX_ATTEMPTS 轮，仍失败则抛错（不静默）。
//   4. 合并成功后保持既有部署链：dispatch main ci -> 等其 success -> dispatch deploy（幂等：已有同 main
//      SHA 的 workflow_dispatch 部署在途/成功时跳过重复 dispatch）。
//   5. 同一 PR 分支的并发 auto-merge run 由 workflow concurrency group 串行化；已合并/关闭的 PR 直接 skip，
//      因此每个 PR 只会成功合并一次。
//
// gh 调用通过依赖注入（默认 spawnSync）以便离线单测完整覆盖状态机。
import { spawnSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateAutoMerge, isRetryableMergeError, normalizeMergeState } from "./pr-auto-merge-gate.mjs";

// attempt 1/3/5 为合并机会，2/4 用于 BEHIND 后的 update-branch + 复验 CI；共支持至多 2 次 main 前进竞态重试。
export const MAX_ATTEMPTS = 5;

export const DEFAULT_TIMING = Object.freeze({
  pollMs: 15_000,
  dispatchPollMs: 10_000,
  dispatchAttempts: 30,
  completionAttempts: 100,
  mergeablePollMs: 4_000,
  mergeableAttempts: 15,
  updateAdvancePollMs: 2_000,
  updateAdvanceAttempts: 10,
});

const IN_FLIGHT = new Set(["in_progress", "queued", "waiting", "requested", "pending"]);

export function defaultGh(args) {
  const result = spawnSync("gh", args, {
    encoding: "utf8",
    env: process.env,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) return { status: 1, stdout: "", stderr: result.error.message };
  return { status: result.status ?? 1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

const compact = (value, limit = 800) => {
  const text = String(value ?? "").trim();
  return text.length > limit ? `…${text.slice(-limit)}` : text;
};

/**
 * 运行一次自动合并编排。
 * `gh` / `sleep` / `log` 可注入；返回 { outcome: "merged" | "skip", ... }，失败时抛错（CLI 退出码 1）。
 */
export async function runAutoMerge({
  env = process.env,
  gh = defaultGh,
  sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms)),
  log = (message) => console.log(message),
  timing = DEFAULT_TIMING,
  maxAttempts = MAX_ATTEMPTS,
} = {}) {
  const repo = String(env.REPO ?? "").trim();
  if (!repo) throw new Error("REPO is required");
  const runId = String(env.RUN_ID ?? "").trim();
  const headSha = String(env.HEAD_SHA ?? "").trim();
  const runConclusion = String(env.RUN_CONCLUSION ?? "").trim();
  const prHint = String(env.PR_HINT ?? "").trim();

  const call = (args, { allowFail = false, context = "gh" } = {}) => {
    const result = gh(args);
    if (!allowFail && result.status !== 0) {
      throw new Error(`${context} failed (exit ${result.status}): ${compact(result.stderr || result.stdout || "")}`);
    }
    return result;
  };
  const apiJson = (args, context) => JSON.parse(call(["api", ...args], { context }).stdout);
  const pages = (path, context) => {
    const out = apiJson(["--paginate", "--slurp", path], context);
    return Array.isArray(out) ? out : [out];
  };

  const fetchPr = (prNumber) => apiJson([`repos/${repo}/pulls/${prNumber}`], `fetch PR #${prNumber}`);
  const fetchFiles = (prNumber) =>
    pages(`repos/${repo}/pulls/${prNumber}/files?per_page=100`, `fetch files of PR #${prNumber}`).flatMap((page) =>
      Array.isArray(page) ? page : Array.isArray(page?.items) ? page.items : [],
    );
  const fetchJobs = (id) =>
    pages(`repos/${repo}/actions/runs/${id}/jobs?per_page=100`, `fetch jobs of run ${id}`).flatMap((page) =>
      Array.isArray(page?.jobs) ? page.jobs : Array.isArray(page) ? page : [],
    );
  const getRun = (id) => apiJson([`repos/${repo}/actions/runs/${id}`], `fetch run ${id}`);
  const listWorkflowRuns = (workflow, branch, { event, perPage = 30 } = {}) => {
    const query = new URLSearchParams({ branch, per_page: String(perPage) });
    if (event) query.set("event", event);
    const data = apiJson([`repos/${repo}/actions/workflows/${workflow}/runs?${query.toString()}`], `list ${workflow} runs`);
    return Array.isArray(data?.workflow_runs) ? data.workflow_runs : [];
  };

  const waitForMergeable = async (prNumber) => {
    let pr = fetchPr(prNumber);
    for (let i = 0; i < timing.mergeableAttempts && normalizeMergeState(pr) === "UNKNOWN"; i += 1) {
      await sleep(timing.mergeablePollMs);
      pr = fetchPr(prNumber);
    }
    return pr;
  };

  const waitForRunCompletion = async (id, label) => {
    for (let i = 0; i < timing.completionAttempts; i += 1) {
      const run = getRun(id);
      if (run.status === "completed") return run;
      await sleep(timing.pollMs);
    }
    throw new Error(`timed out waiting for ${label} run ${id}`);
  };

  /**
   * 复用或 dispatch 一个 workflow_dispatch run，并等待它出现在 run 列表中。
   * - 同 head 的在途 run 直接复用（幂等/并发收敛）。
   * - 同 head 的已完成 run：reuseAnyCompleted=true 时复用（复验 run 由 gate 重新裁决）；
   *   否则仅复用 success（main ci 的失败 run 不复用，重新跑一次以获取最新结果）。
   */
  const ensureWorkflowRun = async ({ workflow, branch, sha, label, reuseAnyCompleted = false }) => {
    const runs = listWorkflowRuns(workflow, branch, { event: "workflow_dispatch" });
    const inFlight = runs.find((r) => r.head_sha === sha && IN_FLIGHT.has(r.status));
    if (inFlight) {
      log(`Reusing in-flight ${workflow} run ${inFlight.id} for ${sha} on ${branch}.`);
      return { runId: inFlight.id, reused: true };
    }
    const completedSuccess = runs.find(
      (r) => r.head_sha === sha && r.status === "completed" && r.conclusion === "success",
    );
    if (completedSuccess) {
      log(`Reusing successful ${workflow} run ${completedSuccess.id} for ${sha} on ${branch}.`);
      return { runId: completedSuccess.id, reused: true };
    }
    if (reuseAnyCompleted) {
      const completed = runs.find((r) => r.head_sha === sha && r.status === "completed");
      if (completed) {
        log(`Reusing completed ${workflow} run ${completed.id} (${completed.conclusion}) for ${sha} on ${branch}.`);
        return { runId: completed.id, reused: true };
      }
    }

    const knownIds = new Set(runs.map((r) => r.id));
    log(`Dispatching ${label}: ${workflow} on ${branch} (${sha}).`);
    call(["workflow", "run", workflow, "--repo", repo, "--ref", branch], { context: `dispatch ${workflow}` });
    for (let i = 0; i < timing.dispatchAttempts; i += 1) {
      await sleep(timing.dispatchPollMs);
      const fresh = listWorkflowRuns(workflow, branch, { event: "workflow_dispatch" });
      const found = fresh.find((r) => r.head_sha === sha && !knownIds.has(r.id));
      if (found) return { runId: found.id, reused: false };
    }
    throw new Error(`dispatched ${workflow} run for ${sha} on ${branch} not found; refusing to continue`);
  };

  const dispatchMainChain = async () => {
    const mainSha = call(["api", `repos/${repo}/git/ref/heads/main`, "--jq", ".object.sha"], {
      context: "read main sha",
    }).stdout.trim();
    if (!/^[0-9a-f]{40}$/i.test(mainSha)) throw new Error(`invalid remote main sha: '${mainSha}'`);

    log(`Dispatching ci on main (${mainSha}) to verify blocking gates.`);
    const ci = await ensureWorkflowRun({
      workflow: "ci.yml",
      branch: "main",
      sha: mainSha,
      label: "main ci",
      reuseAnyCompleted: false,
    });
    log(`Waiting for ci run ${ci.runId} (main ${mainSha})...`);
    const ciRun = await waitForRunCompletion(ci.runId, "main ci");
    if (ciRun.conclusion !== "success") {
      throw new Error(`main ci run ${ci.runId} concluded '${ciRun.conclusion}'; deploy not dispatched`);
    }
    log(`✅ main ci ${ci.runId} passed.`);

    // 并发合并可能已为同一 main SHA dispatch 了精确部署（workflow_dispatch 的 head_sha == 目标 SHA）。
    // 仅复用 workflow_dispatch 部署：workflow_run 触发的 deploy run 记录的 head_sha 是触发时 main 顶端，
    // 不能证明其目标就是该 SHA。
    const deploys = listWorkflowRuns("deploy.yml", "main", { event: "workflow_dispatch" });
    const existing = deploys.find(
      (r) =>
        r.head_sha === mainSha &&
        (IN_FLIGHT.has(r.status) || (r.status === "completed" && r.conclusion === "success")),
    );
    if (existing) {
      log(
        `Deploy for main ${mainSha} already ${existing.status}${existing.conclusion ? `/${existing.conclusion}` : ""} ` +
          `(run ${existing.id}); skipping duplicate dispatch.`,
      );
      return { mainSha, mainCiRunId: ci.runId, deployRunId: existing.id, deployDispatched: false };
    }
    log(`Dispatching deploy on main (${mainSha})...`);
    call(["workflow", "run", "deploy.yml", "--repo", repo, "--ref", "main"], { context: "dispatch deploy" });
    log("✅ deploy dispatched on main.");
    return { mainSha, mainCiRunId: ci.runId, deployDispatched: true };
  };

  let prNumber;
  if (/^\d+$/.test(prHint)) prNumber = Number(prHint);
  else {
    const openPrs = apiJson([`repos/${repo}/pulls?state=open&per_page=50`], "list open PRs");
    const match = Array.isArray(openPrs) ? openPrs.find((p) => p?.head?.sha === headSha) : null;
    prNumber = match ? match.number : null;
  }
  if (!prNumber) {
    log(`No open PR matches SHA ${headSha}; skipping auto-merge.`);
    return { outcome: "skip", reason: "no open PR matches workflow_run head_sha" };
  }

  let jobs = await fetchJobs(runId);
  let workflowRun = { event: "pull_request", head_sha: headSha, conclusion: runConclusion };
  let pr = await waitForMergeable(prNumber);
  let prFiles = await fetchFiles(prNumber);

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (attempt > 1) {
      pr = await waitForMergeable(prNumber);
      prFiles = await fetchFiles(prNumber);
    }
    const decision = evaluateAutoMerge({
      workflowRun,
      jobs,
      pr,
      prFiles,
      repoFullName: repo,
      allowDispatchedRun: attempt > 1,
    });
    log(`Auto-merge gate decision (attempt ${attempt}/${maxAttempts}): ${JSON.stringify(decision)}`);

    if (decision.action === "skip" || (decision.allow !== true && decision.skip === true)) {
      log(`Skipping auto-merge: ${decision.reason}`);
      return { outcome: "skip", reason: decision.reason };
    }

    if (decision.action === "update-branch") {
      if (attempt >= maxAttempts) {
        throw new Error(`PR #${prNumber} is still BEHIND after ${maxAttempts} attempts: ${decision.reason}`);
      }
      const oldHead = pr.head?.sha;
      log(`PR #${prNumber} is behind main (${oldHead}); updating branch and re-verifying blocking gates.`);
      call(["pr", "update-branch", String(prNumber), "--repo", repo], {
        context: `update-branch PR #${prNumber}`,
      });
      let updated = fetchPr(prNumber);
      for (let i = 0; i < timing.updateAdvanceAttempts && updated?.head?.sha === oldHead; i += 1) {
        await sleep(timing.updateAdvancePollMs);
        updated = fetchPr(prNumber);
      }
      const newHead = updated?.head?.sha;
      if (!newHead || newHead === oldHead) {
        throw new Error(`update-branch did not produce a new head for PR #${prNumber} (still ${oldHead})`);
      }
      if (updated?.state !== "open") {
        log(`PR #${prNumber} is no longer open after update-branch (state=${updated?.state}); skipping.`);
        return { outcome: "skip", reason: "PR no longer open after update-branch" };
      }
      const branch = updated?.head?.ref;
      if (!branch) throw new Error(`PR #${prNumber} has no head ref after update-branch`);

      // update-branch 由 GITHUB_TOKEN 执行，GitHub 不会因此触发 pull_request workflow；
      // 必须显式 dispatch ci 到新 head 并等其完成，再用 jobs 重新过门禁。
      const ci = await ensureWorkflowRun({
        workflow: "ci.yml",
        branch,
        sha: newHead,
        label: "revalidation ci",
        reuseAnyCompleted: true,
      });
      log(`Waiting for revalidation ci run ${ci.runId} on ${branch} (${newHead})...`);
      const run = await waitForRunCompletion(ci.runId, "revalidation ci");
      if (run.head_sha && run.head_sha !== newHead) {
        throw new Error(`revalidation run head ${run.head_sha} != updated PR head ${newHead}`);
      }
      jobs = await fetchJobs(ci.runId);
      workflowRun = { event: "workflow_dispatch", head_sha: newHead, conclusion: run.conclusion };
      pr = updated;
      continue;
    }

    // 仅 action=merge 且 allow=true 才允许合并；block/未知一律 fail-closed。
    if (decision.action !== "merge" || decision.allow !== true) {
      // 上游 pull_request CI 已失败并告警时，首轮 block 不重复抛红，避免 main 上产生双倍 pr-auto-merge 失败噪音（CI-B2）；
      // 复验轮（attempt > 1）仍 fail-closed 抛错，确保 update-branch 后的回归必被告警。
      if (
        attempt === 1 &&
        workflowRun.event === "pull_request" &&
        workflowRun.conclusion === "failure" &&
        decision.action === "block"
      ) {
        log(`::warning::Auto-merge skipped (upstream CI already failed): ${decision.reason}`);
        return { outcome: "skip", reason: decision.reason };
      }
      throw new Error(`Auto-merge blocked: ${decision.reason}`);
    }
    const headToMerge = pr.head?.sha;
    log(`Merging PR #${prNumber} (${headToMerge}) into main: ${decision.reason}`);
    const merge = call(
      ["pr", "merge", String(prNumber), "--repo", repo, "--squash", "--match-head-commit", headToMerge],
      { allowFail: true },
    );
    if (merge.status !== 0) {
      const message = `${merge.stderr ?? ""}\n${merge.stdout ?? ""}`.trim();
      if (isRetryableMergeError(message) && attempt < maxAttempts) {
        log(
          `Merge race detected (main advanced): ${compact(message, 300)}; ` +
            `re-evaluating PR state (attempt ${attempt + 1}/${maxAttempts}).`,
        );
        pr = await waitForMergeable(prNumber);
        continue;
      }
      throw new Error(`gh pr merge failed (exit ${merge.status}): ${compact(message)}`);
    }
    log(`✅ PR #${prNumber} merged.`);
    const chain = await dispatchMainChain();
    return { outcome: "merged", prNumber, headSha: headToMerge, attempts: attempt, ...chain };
  }
  throw new Error(`auto-merge loop exhausted for PR #${prNumber}`);
}

const invoked = process.argv[1] ? realpathSync(resolve(process.argv[1])) : "";
const self = realpathSync(fileURLToPath(import.meta.url));
if (invoked === self) {
  runAutoMerge()
    .then((result) => {
      console.log(JSON.stringify(result));
    })
    .catch((error) => {
      console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    });
}

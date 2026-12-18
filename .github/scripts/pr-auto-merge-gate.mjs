#!/usr/bin/env node
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { classifyDeployGate } from "../../ops/scripts/dev/deploy-gate.mjs";

const DOCS_ONLY_RE = /^(docs\/|\.github\/(ISSUE_TEMPLATE|pull_request_template)|.*\.md$)/;
const ALWAYS_REQUIRED_JOBS = ["detect changes", "lint + typecheck", "ci summary gate"];
const CODE_BLOCKING_JOBS = [
  "unit (vitest)",
  "ops release-gate self-tests",
  "unit (qa receiver)",
  "cloudflare-ops + bundle",
];
const HOLD_LABELS = new Set(["do-not-merge", "hold"]);
// GitHub 只有在这些 mergeStateStatus 下才允许 squash 合并（strict=true 时 BEHIND 会被拒绝）。
// UNSTABLE 表示仅非 required 检查失败；本 gate 已独立校验 canonical 阻塞门禁，故允许合入。
const MERGE_READY_STATES = new Set(["CLEAN", "UNSTABLE", "HAS_HOOKS"]);
// `gh pr merge` 在主干前进（BEHIND）时返回的典型文案：可重试的唯一信号。
const RETRYABLE_MERGE_ERROR_RE =
  /not up to date with the base branch|head branch is not up to date|base branch was modified|base branch changed|merge conflict/i;

export function isDocsOnlyFiles(files) {
  if (!Array.isArray(files) || files.length === 0) return false;
  return files.every((f) => DOCS_ONLY_RE.test(String(f?.filename ?? f ?? "")));
}

/**
 * 归一化 PR 的可合并状态。
 * REST `GET /pulls/{n}` 返回 `mergeable_state`（小写）与 `mergeable`（bool）；
 * GraphQL / `gh pr view` 返回 `mergeStateStatus`（大写）与 `mergeable`（枚举）。
 * 无法证明状态时返回 UNKNOWN（fail-closed，由调用方轮询或拦截）。
 */
export function normalizeMergeState(pr) {
  const raw = pr?.mergeStateStatus ?? pr?.mergeable_state ?? pr?.mergeableStatus;
  if (typeof raw === "string" && raw.trim()) return raw.trim().toUpperCase();
  const mergeable = typeof pr?.mergeable === "string" ? pr.mergeable.trim().toUpperCase() : "";
  if (mergeable === "CONFLICTING") return "DIRTY";
  return "UNKNOWN";
}

export function isRetryableMergeError(message) {
  return RETRYABLE_MERGE_ERROR_RE.test(String(message ?? ""));
}

function classifyMergeability(pr) {
  const state = normalizeMergeState(pr);
  const mergeable = pr?.mergeable;
  const conflicting =
    state === "DIRTY" || mergeable === false || String(mergeable ?? "").toUpperCase() === "CONFLICTING";
  return { state, conflicting };
}

/**
 * 纯判定函数（不触网、不执行 gh），供 pr-auto-merge-driver 与离线单测共用。
 * 返回 action：merge | update-branch | skip | block，同时保留 allow/skip 布尔位。
 * 顺序：先校验 workflow_run/PR 身份与门禁，再校验可合并状态；只有门禁全绿且 BEHIND 才触发自愈。
 * @param {{allowDispatchedRun?: boolean}} [options] allowDispatchedRun 仅用于 update-branch 后显式 dispatch
 *   的 CI 复验 run（workflow_dispatch）；默认仍只接受 pull_request 触发的 ci run。
 */
export function evaluateAutoMerge({ workflowRun, jobs, pr, prFiles, repoFullName, allowDispatchedRun = false }) {
  const isPullRequestRun = workflowRun?.event === "pull_request";
  const isDispatchedRevalidation = allowDispatchedRun === true && workflowRun?.event === "workflow_dispatch";
  if (!workflowRun || (!isPullRequestRun && !isDispatchedRevalidation)) {
    return { allow: false, skip: true, action: "skip", reason: "not a pull_request workflow_run" };
  }
  if (!pr || pr.state !== "open") {
    return { allow: false, skip: true, action: "skip", reason: "no open PR found for workflow_run" };
  }
  if (pr.draft) {
    return { allow: false, skip: true, action: "skip", reason: `PR #${pr.number} is draft` };
  }
  if (pr.base?.ref !== "main") {
    return {
      allow: false,
      skip: true,
      action: "skip",
      reason: `PR #${pr.number} base is ${pr.base?.ref}, not main`,
    };
  }
  if (pr.head?.repo?.full_name !== repoFullName) {
    return {
      allow: false,
      skip: true,
      action: "skip",
      reason: `PR #${pr.number} is from fork (${pr.head?.repo?.full_name})`,
    };
  }
  if (pr.head?.sha !== workflowRun.head_sha) {
    return {
      allow: false,
      skip: true,
      action: "skip",
      reason: `stale CI run (${workflowRun.head_sha} != ${pr.head?.sha})`,
    };
  }
  const labels = (pr.labels ?? []).map((l) => String(l?.name ?? l ?? "").toLowerCase());
  const holdLabel = labels.find((l) => HOLD_LABELS.has(l));
  if (holdLabel) {
    return { allow: false, skip: true, action: "skip", reason: `PR #${pr.number} has hold label '${holdLabel}'` };
  }

  const jobMap = new Map((jobs ?? []).map((j) => [j.name, j]));
  const badJobs = (jobs ?? [])
    .filter((j) => j.conclusion === "failure" || j.conclusion === "cancelled")
    .map((j) => j.name);
  const gateCheck = classifyDeployGate(badJobs);
  if (gateCheck.blocking.length > 0 || gateCheck.unknown.length > 0) {
    return {
      allow: false,
      skip: false,
      action: "block",
      reason: `blocking/unknown failed or cancelled jobs: ${[...gateCheck.blocking, ...gateCheck.unknown].join(", ")}`,
    };
  }

  for (const name of ALWAYS_REQUIRED_JOBS) {
    const job = jobMap.get(name);
    if (!job || job.conclusion !== "success") {
      return {
        allow: false,
        skip: false,
        action: "block",
        reason: `false-success guard: required job '${name}' conclusion is '${job?.conclusion ?? "missing"}'`,
      };
    }
  }

  const docsOnly = isDocsOnlyFiles(prFiles);
  for (const name of CODE_BLOCKING_JOBS) {
    const job = jobMap.get(name);
    const conclusion = job?.conclusion ?? "missing";
    if (conclusion === "success") continue;
    if (conclusion === "skipped" && docsOnly) continue;
    return {
      allow: false,
      skip: false,
      action: "block",
      reason: `false-success guard: blocking job '${name}' is '${conclusion}' (docsOnly=${docsOnly})`,
    };
  }

  // 以下仅在阻塞门禁/防假绿全部通过后评估合并状态：门禁红的 PR 绝不做 update-branch 浪费新 CI，
  // 且任何无法证明可合并的状态都 fail-closed。
  const { state: mergeState, conflicting } = classifyMergeability(pr);
  if (conflicting || mergeState === "DIRTY") {
    return {
      allow: false,
      skip: false,
      action: "block",
      reason: `PR #${pr.number} has merge conflicts (mergeStateStatus=${mergeState})`,
    };
  }
  if (mergeState === "BEHIND") {
    return {
      allow: false,
      skip: false,
      action: "update-branch",
      mergeState,
      reason: `PR #${pr.number} is behind main (mergeStateStatus=BEHIND); updating branch and re-verifying`,
    };
  }
  if (mergeState === "BLOCKED") {
    return {
      allow: false,
      skip: false,
      action: "block",
      mergeState,
      reason: `PR #${pr.number} merge is blocked by branch protection (mergeStateStatus=BLOCKED)`,
    };
  }
  if (!MERGE_READY_STATES.has(mergeState)) {
    return {
      allow: false,
      skip: false,
      action: "block",
      mergeState,
      reason: `PR #${pr.number} mergeability is not proven (mergeStateStatus=${mergeState})`,
    };
  }

  return {
    allow: true,
    skip: false,
    action: "merge",
    mergeState,
    reason: `verified all blocking gates passed (non-blocking allowed: ${gateCheck.allowed.join(", ") || "none"})`,
  };
}

export function parseCliArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === "--allow-dispatched") {
      args[token] = true;
    } else if (token === "--payload-file" || token === "--jobs-file" || token === "--pr-file" || token === "--files-file") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) {
        throw new Error(`Missing value for ${token}`);
      }
      args[token] = value;
      i += 1;
    }
  }
  return args;
}

export function loadCliInput(argv = process.argv.slice(2), env = process.env) {
  const args = parseCliArgs(argv);
  if (args["--payload-file"]) {
    return JSON.parse(readFileSync(args["--payload-file"], "utf8"));
  }
  if (args["--jobs-file"] || args["--pr-file"] || args["--files-file"]) {
    if (!args["--jobs-file"] || !args["--pr-file"] || !args["--files-file"]) {
      throw new Error("File mode requires --jobs-file, --pr-file, and --files-file together");
    }
    return {
      workflowRun: {
        event: env.WORKFLOW_EVENT || "pull_request",
        head_sha: env.HEAD_SHA,
        conclusion: env.RUN_CONCLUSION,
      },
      jobs: JSON.parse(readFileSync(args["--jobs-file"], "utf8")),
      pr: JSON.parse(readFileSync(args["--pr-file"], "utf8")),
      prFiles: JSON.parse(readFileSync(args["--files-file"], "utf8")),
      repoFullName: env.REPO,
    };
  }
  return JSON.parse(readFileSync(0, "utf8"));
}

function runCli() {
  const argv = process.argv.slice(2);
  const args = parseCliArgs(argv);
  const input = loadCliInput(argv);
  const result = evaluateAutoMerge({ ...input, allowDispatchedRun: args["--allow-dispatched"] === true });
  console.log(JSON.stringify(result));
  if (!result.allow && !result.skip) process.exitCode = 1;
}

const invoked = process.argv[1] ? realpathSync(resolve(process.argv[1])) : "";
const self = realpathSync(fileURLToPath(import.meta.url));
if (invoked === self) runCli();

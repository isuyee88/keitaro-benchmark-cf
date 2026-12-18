import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(new URL("../../../.github/workflows/pr-auto-merge.yml", import.meta.url), "utf8");
const ciWorkflow = readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8");
const driver = readFileSync(new URL("../../../.github/scripts/pr-auto-merge-driver.mjs", import.meta.url), "utf8");

test("pr-auto-merge delegates fail-closed gate + BEHIND self-heal + deploy chain to the driver", () => {
  assert.match(workflow, /node \.github\/scripts\/pr-auto-merge-driver\.mjs/);
  assert.match(workflow, /actions: write/, "dispatching + update-branch requires actions: write");
  assert.match(workflow, /contents: write/);
  assert.match(workflow, /pull-requests: write/);
  // gate 仍必须在 driver 内执行，且 BEHIND 自愈只发生在 gate 全绿之后。
  assert.match(driver, /evaluateAutoMerge/);
  assert.match(driver, /update-branch/);
  // 合并后必须等 main ci 成功再 dispatch deploy（bot push 不链式触发 workflow）。
  assert.match(driver, /workflow", "run", workflow, "--repo", repo, "--ref", branch/);
  assert.match(driver, /workflow: "ci\.yml"/);
  assert.match(driver, /listWorkflowRuns\("deploy\.yml"/);
  assert.match(driver, /ciRun\.conclusion !== "success"/, "main ci must fail closed before deploy");
});

test("pr-auto-merge serializes concurrent runs per PR branch instead of per run id", () => {
  const concurrencyBlock = workflow.slice(workflow.indexOf("\nconcurrency:"), workflow.indexOf("\npermissions:"));
  assert.match(concurrencyBlock, /group: pr-auto-merge-\$\{\{ github\.event\.workflow_run\.head_branch \}\}/);
  assert.doesNotMatch(concurrencyBlock, /workflow_run\.id/, "per-run groups would let two runs race the same PR");
  assert.match(concurrencyBlock, /cancel-in-progress: false/);
});

test("pr-auto-merge triggers only on pull_request ci completion (success or failure) and checks out helper deps", () => {
  assert.match(workflow, /workflows: \[ci\]/);
  assert.match(workflow, /types: \[completed\]/);
  assert.match(workflow, /github\.event\.workflow_run\.event == 'pull_request'/);
  assert.match(workflow, /github\.event\.workflow_run\.conclusion == 'success'/);
  assert.match(workflow, /github\.event\.workflow_run\.conclusion == 'failure'/);
  const sparse = workflow.slice(workflow.indexOf("sparse-checkout:"), workflow.indexOf("Verify non-false-success"));
  assert.match(sparse, /\.github\/scripts/);
  assert.match(sparse, /ops\/scripts\/dev/);
  for (const name of ["RUN_ID", "HEAD_SHA", "RUN_CONCLUSION", "PR_HINT", "REPO"]) {
    assert.match(workflow, new RegExp(`${name}:`), `driver env ${name} must be passed`);
  }
});

test("gated self-heal never weakens blocking gates: driver re-evaluates new-head jobs after update-branch", () => {
  // update-branch 之后必须 dispatch 复验 ci、读取该 run 的 jobs，并以 allowDispatchedRun 重新过门禁。
  assert.match(driver, /label: "revalidation ci"/);
  assert.match(driver, /jobs = await fetchJobs\(ci\.runId\)/);
  assert.match(driver, /allowDispatchedRun: attempt > 1/);
  assert.match(driver, /isRetryableMergeError/);
});

test("ci.yml exposes workflow_dispatch so update-branch revalidation and bot-merge dispatch are accepted", () => {
  // 2026-12-17 实测：合并 #1654 后 pr-auto-merge 的 `gh workflow run ci.yml --ref main` 因
  // ci.yml 只有 push/pull_request 触发而报 HTTP 422，导致 main 门禁/部署仍未触发。
  const onBlock = ciWorkflow.slice(ciWorkflow.indexOf("\non:"), ciWorkflow.indexOf("\nconcurrency:"));
  assert.match(onBlock, /workflow_dispatch:/, "ci.yml must declare workflow_dispatch");
});

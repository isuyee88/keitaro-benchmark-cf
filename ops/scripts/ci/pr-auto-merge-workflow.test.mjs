import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(new URL("../../../.github/workflows/pr-auto-merge.yml", import.meta.url), "utf8");
const ciWorkflow = readFileSync(new URL("../../../.github/workflows/ci.yml", import.meta.url), "utf8");

test("pr-auto-merge keeps the bot-merge deploy chain: merge -> dispatch ci on main", () => {
  // GitHub 默认不链式触发 GITHUB_TOKEN 产生的 push：bot（auto-merge）合并后若不显式 dispatch，
  // main 会前进但 deploy.yml 永不触发（生产静默落后，2026-12-17 实测 88d78eaf 即为此情形）。
  assert.match(workflow, /gh workflow run ci\.yml/, "merge step must dispatch ci.yml on main");
  assert.match(workflow, /--ref main/, "dispatch must target main");
  assert.match(workflow, /actions: write/, "dispatching a workflow requires actions: write");
  const mergeIndex = workflow.indexOf("gh pr merge");
  const dispatchIndex = workflow.indexOf("gh workflow run ci.yml");
  assert.ok(mergeIndex > 0 && dispatchIndex > mergeIndex, "dispatch must happen after the merge");
  // workflow_dispatch 的 ci run 不会触发 deploy.yml workflow_run（实测 2026-12-17），必须显式 dispatch deploy。
  assert.match(workflow, /gh run watch/, "must wait for dispatched main ci before deploying");
  const watchIndex = workflow.indexOf("gh run watch");
  const deployIndex = workflow.indexOf("gh workflow run deploy.yml");
  assert.ok(deployIndex > watchIndex, "deploy dispatch must happen only after main ci passes");
  assert.match(workflow, /--exit-status/, "ci watch must fail closed on failed ci");
});

test("pr-auto-merge fails closed when the dispatch cannot be issued", () => {
  // set -euo pipefail + 显式 dispatch：任一步失败即 job 失败，不允许“合并成功但未验证/未部署”被视为成功。
  assert.match(workflow, /set -euo pipefail/);
  assert.doesNotMatch(workflow, /gh workflow run ci\.yml[^\n]*\|\|\s*true/, "dispatch must not swallow failures");
});

test("ci.yml exposes workflow_dispatch so the bot-merge dispatch is accepted (HTTP 422 guard)", () => {
  // 2026-12-17 实测：合并 #1654 后 pr-auto-merge 的 `gh workflow run ci.yml --ref main` 因
  // ci.yml 只有 push/pull_request 触发而报 HTTP 422，导致 main 门禁/部署仍未触发。
  const onBlock = ciWorkflow.slice(ciWorkflow.indexOf("\non:"), ciWorkflow.indexOf("\nconcurrency:"));
  assert.match(onBlock, /workflow_dispatch:/, "ci.yml must declare workflow_dispatch");
});

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const workflow = readFileSync(new URL("../../../.github/workflows/pr-auto-merge.yml", import.meta.url), "utf8");

test("pr-auto-merge keeps the bot-merge deploy chain: merge -> dispatch ci on main", () => {
  // GitHub 默认不链式触发 GITHUB_TOKEN 产生的 push：bot（auto-merge）合并后若不显式 dispatch，
  // main 会前进但 deploy.yml 永不触发（生产静默落后，2026-12-17 实测 88d78eaf 即为此情形）。
  assert.match(workflow, /gh workflow run ci\.yml/, "merge step must dispatch ci.yml on main");
  assert.match(workflow, /--ref main/, "dispatch must target main");
  assert.match(workflow, /actions: write/, "dispatching a workflow requires actions: write");
  const mergeIndex = workflow.indexOf("gh pr merge");
  const dispatchIndex = workflow.indexOf("gh workflow run ci.yml");
  assert.ok(mergeIndex > 0 && dispatchIndex > mergeIndex, "dispatch must happen after the merge");
});

test("pr-auto-merge fails closed when the dispatch cannot be issued", () => {
  // set -euo pipefail + 显式 dispatch：任一步失败即 job 失败，不允许“合并成功但未验证/未部署”被视为成功。
  assert.match(workflow, /set -euo pipefail/);
  assert.doesNotMatch(workflow, /gh workflow run ci\.yml[^\n]*\|\|\s*true/, "dispatch must not swallow failures");
});

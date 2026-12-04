#!/usr/bin/env node
/**
 * issue-triage.mjs —— 按「最新时间优先」拉开放 issue 并输出分类表（#753/#720/#719 裁决基线）。
 *
 * 规则（用户指令）：开放 issue 以最新时间为准；冲突时以最新建立的为准（最新 3 条为最终依据）。
 * 本脚本只读 GitHub，不写入；用于每轮开工前重建分类基线。
 *
 * 用法：
 *   node ops/scripts/dev/issue-triage.mjs [--repo <o/r>] [--json <out>] [--limit <n>]
 */
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const repo = arg("repo", "isuyee88/keitaro-benchmark-cf");
const limit = arg("limit", "100");
const jsonOut = arg("json");

const r = spawnSync(
  "gh",
  ["issue", "list", "--repo", repo, "--state", "open", "--limit", limit, "--json", "number,title,createdAt,labels"],
  { encoding: "utf8", shell: process.platform === "win32" },
);
if (r.status !== 0) {
  console.error(`[FAIL] gh issue list\n${r.stderr ?? ""}`);
  process.exit(1);
}
const issues = JSON.parse(r.stdout).sort((a, b) => b.createdAt.localeCompare(a.createdAt));

// 分类规则：按业务流归类（与 docs/renovation-review-2026-12-04.md §五 一致）。
const RULES = [
  ["C0 权威基线（最新优先）", [753, 720, 719]],
  ["C1 核心链路 点击→归因→转化→对账", [664, 622, 630, 623, 628, 640, 545, 584, 108, 443]],
  ["C2 数据可信 报表与对账口径", [662, 492, 494, 537, 555, 554, 677]],
  ["C3 运营工作台 对象与页面效率", [538, 543, 614, 616, 617, 530, 500, 676, 668, 681]],
  ["C4 安全与合规", [666, 683, 682]],
  ["C5 平台额度与运维", [665, 663, 670, 605]],
  ["C6 架构治理与瘦身", [669]],
];

const byNum = new Map(issues.map((i) => [i.number, i]));
const assigned = new Set();
console.log(`\n开放 issue 共 ${issues.length} 条（${repo}）\n最新 3 条为最终依据：`);
issues.slice(0, 3).forEach((i) => console.log(`  #${i.number}  ${i.createdAt.slice(0, 10)}  ${i.title.slice(0, 58)}`));

for (const [name, nums] of RULES) {
  const hit = nums.map((n) => byNum.get(n)).filter(Boolean);
  if (!hit.length) continue;
  console.log(`\n## ${name}（${hit.length}）`);
  for (const i of hit) {
    assigned.add(i.number);
    console.log(`  #${i.number}  ${i.createdAt.slice(0, 10)}  ${i.title.slice(0, 66)}`);
  }
}
const un = issues.filter((i) => !assigned.has(i.number));
if (un.length) {
  console.log(`\n## 未分类（${un.length}）`);
  un.forEach((i) => console.log(`  #${i.number}  ${i.createdAt.slice(0, 10)}  ${i.title.slice(0, 66)}`));
}
if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify(issues, null, 2));
  console.log(`\n[json] ${jsonOut}`);
}

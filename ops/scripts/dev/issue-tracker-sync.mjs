#!/usr/bin/env node
/**
 * issue-tracker-sync.mjs —— 由 GitHub 实际状态生成「开放 Issue 主台账」。
 *
 * 为什么存在：手工台账会漂移。2026-12-06 实测 `docs/issue-master-tracker-2026-12-06.md`
 * 仍把 #942/#947/#948/#930/#953 列为待办，而它们早已关闭 —— 导致重复劳动与错误优先级。
 *
 * 约束：
 *   - 只读 GitHub；只写一个 Markdown 文件。
 *   - 生成内容带 `<!-- generated:issue-tracker-sync -->` 标记与生成时间；请勿手工编辑（改脚本或改 issue）。
 *   - 分类只依据 label / 标题前缀，不引入主观判断；未知项进「未分类」。
 *
 * 用法：
 *   node ops/scripts/dev/issue-tracker-sync.mjs [--repo <o/r>] [--out <md>] [--limit 200] [--check]
 *   --check：只比对，不写文件；内容漂移时 exit 1（CI 每周跑一次即可发现漂移）。
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { buildGhEnv } from "./net-env.mjs";

export const GENERATED_MARKER = "<!-- generated:issue-tracker-sync -->";

/** 分类顺序即输出顺序；每条规则匹配 label 名或标题前缀。 */
export const GROUPS = [
  { key: "p0", title: "P0（当前最高优先，WIP ≤3）", match: (issue) => hasLabel(issue, "p0") },
  { key: "p1", title: "P1", match: (issue) => hasLabel(issue, "p1") },
  { key: "p2", title: "P2", match: (issue) => hasLabel(issue, "p2") },
  {
    key: "baseline",
    title: "权威基线 / 长期跟踪（无优先级标签）",
    match: (issue) => !hasAnyLabel(issue, ["p0", "p1", "p2", "p3"]),
  },
];

export function hasLabel(issue, name) {
  return (issue.labels ?? []).some((label) => (label.name ?? label) === name);
}

export function hasAnyLabel(issue, names) {
  return names.some((name) => hasLabel(issue, name));
}

export function groupIssues(issues) {
  const buckets = new Map(GROUPS.map((group) => [group.key, []]));
  const unclassified = [];
  for (const issue of issues) {
    const group = GROUPS.find((candidate) => candidate.match(issue));
    if (group) buckets.get(group.key).push(issue);
    else unclassified.push(issue);
  }
  return { buckets, unclassified };
}

function labelList(issue) {
  const names = (issue.labels ?? []).map((label) => label.name ?? label).filter(Boolean);
  return names.length ? names.join(", ") : "—";
}

export function renderTracker(issues, { repo, generatedAt }) {
  const { buckets, unclassified } = groupIssues(issues);
  const lines = [];
  lines.push("# 开放 Issue 主台账（自动生成）");
  lines.push("");
  lines.push(GENERATED_MARKER);
  lines.push("");
  lines.push(
    "> 本文件由 `node ops/scripts/dev/issue-tracker-sync.mjs` 生成，**请勿手工编辑**；" +
      "要改分类就改 issue 标签或脚本规则。",
  );
  lines.push(`> 仓库：\`${repo}\`；生成时间：${generatedAt}；开放 issue：**${issues.length}**。`);
  lines.push("");
  lines.push("## 阅读约定");
  lines.push("");
  lines.push("- 优先级以标签 `p0/p1/p2` 为准；无优先级标签的归入「权威基线 / 长期跟踪」。");
  lines.push("- 关闭/合并必须带证据链接；`status/needs-verification`、`known-issue` 表示尚未验收。");
  lines.push("- 每项的验收口径写在 issue 正文；本台账只做索引，不复制正文。");
  lines.push("");
  for (const group of GROUPS) {
    const rows = buckets.get(group.key) ?? [];
    if (!rows.length) continue;
    lines.push(`## ${group.title}（${rows.length}）`);
    lines.push("");
    lines.push("| # | 标题 | 标签 | 更新 |");
    lines.push("|---|---|---|---|");
    for (const issue of rows) {
      const updated = String(issue.updatedAt ?? "").slice(0, 10) || "—";
      lines.push(`| ${issue.number} | ${escapeCell(issue.title)} | ${escapeCell(labelList(issue))} | ${updated} |`);
    }
    lines.push("");
  }
  if (unclassified.length) {
    lines.push(`## 未分类（${unclassified.length}）`);
    lines.push("");
    lines.push("| # | 标题 | 标签 | 更新 |");
    lines.push("|---|---|---|---|");
    for (const issue of unclassified) {
      const updated = String(issue.updatedAt ?? "").slice(0, 10) || "—";
      lines.push(`| ${issue.number} | ${escapeCell(issue.title)} | ${escapeCell(labelList(issue))} | ${updated} |`);
    }
    lines.push("");
  }
  return lines.join("\n") + "\n";
}

function escapeCell(text) {
  return String(text ?? "")
    .replaceAll("|", "\\|")
    .replace(/\r?\n/g, " ");
}

function arg(name, fallback = "") {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1] : fallback;
}

function fetchIssues(repo, limit) {
  const r = spawnSync(
    "gh",
    [
      "issue",
      "list",
      "--repo",
      repo,
      "--state",
      "open",
      "--limit",
      String(limit),
      "--json",
      "number,title,labels,createdAt,updatedAt",
    ],
    { encoding: "utf8", env: buildGhEnv(process.env), timeout: 60_000, windowsHide: true },
  );
  if (r.status !== 0) throw new Error(`gh issue list 失败：${(r.stderr ?? "").slice(-800)}`);
  return JSON.parse(r.stdout);
}

function main() {
  const repo = arg("repo", "isuyee88/keitaro-benchmark-cf");
  const root = resolve(import.meta.dirname, "../../..");
  const out = resolve(root, arg("out", "docs/issue-master-tracker-2026-12-06.md"));
  const limit = Number(arg("limit", "200")) || 200;
  const check = process.argv.includes("--check");

  const issues = fetchIssues(repo, limit);
  const content = renderTracker(issues, { repo, generatedAt: new Date().toISOString() });

  if (check) {
    const current = existsSync(out) ? readFileSync(out, "utf8") : "";
    const strip = (text) => text.replace(/生成时间：[^；\n]+/, "生成时间：<normalized>");
    if (strip(current) !== strip(content)) {
      console.error(`[issue-tracker-sync] 台账与 GitHub 不一致：${out}`);
      process.exit(1);
    }
    console.log(`[issue-tracker-sync] ok（${issues.length} 条开放 issue）`);
    return;
  }
  mkdirSafe(out);
  writeFileSync(out, content, "utf8");
  console.log(`[issue-tracker-sync] 已写入 ${out}（${issues.length} 条开放 issue）`);
}

function mkdirSafe(file) {
  const dir = dirname(file);
  if (!existsSync(dir)) {
    // docs/ 已存在；仅在自定义 --out 指向新目录时创建。
    spawnSync(process.execPath, ["-e", `require('node:fs').mkdirSync(${JSON.stringify(dir)},{recursive:true})`], {
      stdio: "ignore",
    });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  try {
    main();
  } catch (error) {
    console.error(`[issue-tracker-sync] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

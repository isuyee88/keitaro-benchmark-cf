#!/usr/bin/env node
/**
 * ops-inventory.mjs —— ops/ 脚本与测试的「是否仍在使用」证据盘点（只读，不删任何文件）。
 *
 * 为什么重写：手工用 grep/Select-String 拼引用统计会漏掉 package.json、脚本内部清单、
 * 文档与 CI 工作流，从而把**发布门禁自测**误判为死代码。本工具一次覆盖全仓所有文本信源。
 *
 * 输出每个文件：
 *   lines   行数
 *   refs    全仓引用数（排除自身）
 *   via     引用来源（最多 4 个，标出 package.json / workflow / script 三类关键来源）
 *   born    首次提交日期
 *   last    最近改动日期 + 摘要
 *
 * 用法：
 *   node ops/scripts/dev/ops-inventory.mjs [--json out.json] [--top N] [--only tests|scripts]
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename, join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../../..");
const SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  ".wrangler",
  "dist",
  ".agents",
  ".claude",
  "worktrees",
  "coverage",
  "tmp",
  ".gstack",
]);
const TEXT_EXT = new Set([".mjs", ".js", ".cjs", ".ts", ".tsx", ".json", ".yml", ".yaml", ".md", ".toml", ".txt"]);

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    if (SKIP_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    let st;
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    if (st.isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

const all = walk(ROOT);
// 语料：全仓文本文件（含 package.json、workflows、docs、其它脚本）
const corpus = new Map();
for (const f of all) {
  const dot = f.lastIndexOf(".");
  if (dot < 0 || !TEXT_EXT.has(f.slice(dot))) continue;
  try {
    corpus.set(f, readFileSync(f, "utf8"));
  } catch {
    /* 跳过不可读 */
  }
}

function git(args, cwd = ROOT) {
  try {
    return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return "";
  }
}

/** 引用来源分级：package.json / workflow / 脚本内清单 权重更高（说明真的会被执行）。 */
function classify(file) {
  const rel = relative(ROOT, file).replaceAll("\\", "/");
  if (rel === "package.json") return "package.json";
  if (rel.startsWith(".github/workflows/")) return "workflow";
  if (/\.(mjs|js|ts)$/.test(rel)) return "script";
  if (rel.startsWith("docs/")) return "docs";
  return "other";
}

const only = arg("only", "all");
const targets = all.filter((f) => {
  if (!f.includes(join("ops", "scripts"))) return false;
  if (!/\.(mjs|js)$/.test(f)) return false;
  const isTest = /\.test\.mjs$/.test(f);
  if (only === "tests") return isTest;
  if (only === "scripts") return !isTest;
  return true;
});

const rows = [];
for (const file of targets) {
  const stem = basename(file);
  const rel = relative(ROOT, file).replaceAll("\\", "/");
  const lineCount = (corpus.get(file) ?? "").split("\n").length;
  const refs = [];
  for (const [other, text] of corpus) {
    if (other === file) continue;
    // 只按文件名匹配（ops 脚本普遍用 `node ops/.../x.mjs` 或纯文件名引用）
    if (text.includes(stem)) refs.push(classify(other));
  }
  const born = git(["log", "--reverse", "--pretty=%ad", "--date=short", "-1", "--", rel]) || "?";
  const lastLine = git(["log", "--pretty=%ad %s", "--date=short", "-1", "--", rel]);
  const executableRefs = refs.filter((r) => r === "package.json" || r === "workflow" || r === "script");
  rows.push({
    file: rel,
    isTest: /\.test\.mjs$/.test(file),
    lines: lineCount,
    refs: refs.length,
    executableRefs: executableRefs.length,
    via: [...new Set(refs)].slice(0, 4),
    born,
    last: lastLine.slice(0, 60),
  });
}

rows.sort((a, b) => b.lines - a.lines);
const top = Number(arg("top", "20"));

const dead = rows.filter((r) => r.refs === 0);
const notExecuted = rows.filter((r) => r.refs > 0 && r.executableRefs === 0);

console.log(`\nops/ 目标 ${rows.length} 个（${rows.reduce((s, r) => s + r.lines, 0)} 行）`);
console.log(`\n## A. 零引用（${dead.length} 个 / ${dead.reduce((s, r) => s + r.lines, 0)} 行）`);
console.log("   仍需人工确认：可能被外部调度、或已随被测脚本一同废弃。\n");
for (const r of dead.slice(0, top))
  console.log(`  ${String(r.lines).padStart(5)}  refs=0        born=${r.born}  ${r.file}`);

console.log(
  `\n## B. 仅被文档引用、无任何可执行引用（${notExecuted.length} 个 / ${notExecuted.reduce((s, r) => s + r.lines, 0)} 行）`,
);
console.log("   可能是「曾经跑过、现在没人跑」的门禁，需判断该接线还是淘汰。\n");
for (const r of notExecuted.slice(0, top))
  console.log(`  ${String(r.lines).padStart(5)}  refs=${r.refs} via=${r.via.join(",")}  born=${r.born}  ${r.file}`);

console.log(`\n## C. 最大文件的时间线（前 ${top}，含 creator/last change）`);
for (const r of rows.slice(0, top)) {
  console.log(
    `  ${String(r.lines).padStart(5)}  refs=${String(r.refs).padStart(2)} exec=${r.executableRefs}  born=${r.born}  last=${r.last}`,
  );
  console.log(`         ${r.file}`);
}

const jsonOut = arg("json");
if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify(rows, null, 2));
  console.log(`\n[json] ${jsonOut}`);
}
console.log("\n本工具只读，不删除任何文件。");

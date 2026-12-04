#!/usr/bin/env node
/**
 * dead-script-inventory.mjs —— ops/ 脚本「零引用」证据盘点（#753 Phase 5 / 清理硬约束配套）。
 *
 * 为什么存在：2026-12-04 用户明令「清理不得丢功能」，且要求删除前必须证明
 * 「确应丢弃/多余/冗余且无意义」。本脚本只做**只读**证据收集：
 *   对 ops/ 下每个非测试脚本，统计全仓引用数（含 package.json、workflows、docs、其他脚本），
 *   输出零引用候选清单供人工裁决。**它不删除任何文件。**
 *
 * 用法：
 *   node ops/scripts/dev/dead-script-inventory.mjs [--json <out>] [--min-lines <n>]
 */
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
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
]);
const SCAN_EXT = new Set([".mjs", ".js", ".ts", ".tsx", ".json", ".yml", ".yaml", ".md"]);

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

const allFiles = walk(ROOT);
const searchable = allFiles.filter((f) => SCAN_EXT.has(f.slice(f.lastIndexOf("."))));

// 一次性读入所有可搜索文件内容，避免 N×M 次 I/O。
const contents = new Map();
for (const f of searchable) {
  try {
    contents.set(f, readFileSync(f, "utf8"));
  } catch {
    /* 二进制/权限问题跳过 */
  }
}

const opsScripts = allFiles
  .filter((f) => f.includes(`${join("ops", "scripts")}`) && /\.(mjs|js)$/.test(f))
  .filter((f) => !/\.test\.mjs$/.test(f));

const minLines = Number(arg("min-lines", "0"));
const results = [];

for (const script of opsScripts) {
  const rel = relative(ROOT, script).replaceAll("\\", "/");
  const stem = basename(script).replace(/\.(mjs|js)$/, "");
  const lineCount = (contents.get(script) ?? "").split("\n").length;
  if (lineCount < minLines) continue;

  const refs = [];
  for (const [file, text] of contents) {
    if (file === script) continue;
    // 按去扩展名的主干名匹配；主干名需 ≥3 字符以免噪声。
    if (stem.length < 3) continue;
    if (text.includes(stem)) refs.push(relative(ROOT, file).replaceAll("\\", "/"));
  }
  results.push({ script: rel, stem, lines: lineCount, refs: refs.length, referencedBy: refs.slice(0, 6) });
}

results.sort((a, b) => b.lines - a.lines);
const dead = results.filter((r) => r.refs === 0);

console.log(`\nops/ 非测试脚本 ${results.length} 个（总计 ${results.reduce((s, r) => s + r.lines, 0)} 行）`);
console.log(`\n## 零引用候选（${dead.length} 个 / ${dead.reduce((s, r) => s + r.lines, 0)} 行）`);
console.log("以下仅表示**未在仓库内被引用**；删除前仍须人工确认：无外部调度、无文档承诺、无归档证据依赖。\n");
for (const r of dead) console.log(`  ${String(r.lines).padStart(5)}  ${r.script}`);

console.log(`\n## 低引用（1–2 处，需确认引用是否为有效现役路径）`);
for (const r of results.filter((x) => x.refs > 0 && x.refs <= 2).slice(0, 15)) {
  console.log(`  ${String(r.lines).padStart(5)}  refs=${r.refs}  ${r.script}  ← ${r.referencedBy.join(", ")}`);
}

const jsonOut = arg("json");
if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify(results, null, 2));
  console.log(`\n[json] ${jsonOut}`);
}
console.log(`\n注意：本脚本只读，不删除任何文件。`);

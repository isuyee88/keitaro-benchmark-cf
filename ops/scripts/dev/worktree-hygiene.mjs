#!/usr/bin/env node
// worktree-hygiene.mjs —— 周检报告（只读，不执行任何删除）。
// 输出：① 已合并且工作树干净的 worktree（可安全清理候选）② 脏/未合并 worktree（保留）
//       ③ 已合并本地分支 ④ 超龄 stash ⑤ node_modules 副本计数。
// 清理动作由人工按报告逐个核验后执行；本脚本绝不删任何东西。
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const STALE_DAYS = 30;

// 解析 `git worktree list --porcelain`。纯函数，便于单测。
export function parseWorktrees(porcelain) {
  const out = [];
  let cur = null;
  for (const line of porcelain.split("\n")) {
    if (line.startsWith("worktree ")) {
      if (cur) out.push(cur);
      cur = { path: line.slice(9), head: null, branch: null, detached: false };
    } else if (!cur) continue;
    else if (line.startsWith("HEAD ")) cur.head = line.slice(5);
    else if (line.startsWith("branch ")) cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
    else if (line === "detached") cur.detached = true;
  }
  if (cur) out.push(cur);
  return out;
}

// 分类：keep-primary（主工作树，永不列可删）/ keep-detached / keep-dirty / safe-remove（已合并+干净）/ keep-unmerged。
export function classifyWorktree({ merged, dirty, detached, primary }) {
  if (primary) return "keep-primary";
  if (detached) return "keep-detached";
  if (dirty) return "keep-dirty";
  if (merged) return "safe-remove";
  return "keep-unmerged";
}

// stash 超龄判定（now 与 stash 时间戳均为 ms）。纯函数。
export function isStaleStash(stashMs, nowMs, days = STALE_DAYS) {
  return nowMs - stashMs > days * 86400_000;
}

function git(args, cwd) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { code: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}

function main() {
  const root = git(["rev-parse", "--show-toplevel"]).out || process.cwd();
  const mainRef = git(["rev-parse", "--verify", "origin/main"]).code === 0 ? "origin/main" : "main";
  const baseBranch = mainRef === "origin/main" ? "main" : mainRef;
  const mergedBranches = new Set(
    git(["branch", "--merged", mainRef, "--format=%(refname:short)"]).out.split("\n").filter(Boolean),
  );
  // base 分支（main）本身永远不是清理目标，从集合剔除（避免误标主分支可删）。
  mergedBranches.delete(baseBranch);
  const worktrees = parseWorktrees(git(["worktree", "list", "--porcelain"]).out);
  const rows = worktrees.map((wt, i) => {
    const dirty = wt.path && existsSync(wt.path) ? git(["status", "--porcelain"], wt.path).out.length > 0 : true;
    const merged = wt.branch ? mergedBranches.has(wt.branch) : false;
    // git worktree list 首项恒为主工作树，永不列为可删。
    return {
      ...wt,
      dirty,
      merged,
      verdict: classifyWorktree({ merged, dirty, detached: wt.detached, primary: i === 0 }),
    };
  });
  const stashes = git(["stash", "list", "--format=%gd|%ct"])
    .out.split("\n")
    .filter(Boolean)
    .map((l) => {
      const [ref, ct] = l.split("|");
      return { ref, stale: isStaleStash(Number(ct) * 1000, Date.now()) };
    });
  const primaryRoot = worktrees[0]?.path || root;
  const nmCopies = readdirSync(join(primaryRoot, ".."), { withFileTypes: true }).filter(
    (d) => d.isDirectory() && existsSync(join(primaryRoot, "..", d.name, "node_modules")),
  ).length;

  console.log("=== worktree hygiene report (read-only, no deletion) ===");
  console.log(
    `mainRef=${mainRef} worktrees=${rows.length} mergedLocalBranches=${mergedBranches.size} nodeModulesCopies≈${nmCopies}`,
  );
  console.log("\n-- safe-remove candidates (merged + clean) --");
  for (const r of rows.filter((r) => r.verdict === "safe-remove")) console.log(`  ${r.path} [${r.branch}]`);
  console.log("\n-- keep (dirty / unmerged / detached) --");
  for (const r of rows.filter((r) => r.verdict !== "safe-remove"))
    console.log(`  ${r.verdict}: ${r.path} [${r.branch || "detached"}]`);
  console.log("\n-- merged local branches --");
  console.log([...mergedBranches].join(", ") || "(none)");
  console.log("\n-- stale stashes (>30d) --");
  console.log(
    stashes
      .filter((s) => s.stale)
      .map((s) => s.ref)
      .join(", ") || "(none)",
  );
  console.log("\nNOTE: 删除须人工逐个核验后执行；本脚本不删任何东西。");
}

// 仅在直接运行时执行 main（被 import 做单测时不跑）。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();

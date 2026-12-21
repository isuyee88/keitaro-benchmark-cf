#!/usr/bin/env node
// worktree-gc.mjs —— 回收「已合并且干净」的 git worktree，避免长期闲置的树占满磁盘与干扰检索。
//
// 判定（三重，全部满足才回收）：
//   1. 不是主工作树、不在 --keep 列表；
//   2. `git status --porcelain` 为空（无未提交改动；node_modules 等 ignored 项不算）；
//   3. 分支已合并进 origin/main（`git merge-base --is-ancestor`）或对应 PR 已 squash-merged 且 headRefOid === HEAD。
//
// 默认 dry-run；加 --apply 才真正删除。
//
// 用法（仓库根目录）：
//   node ops/scripts/dev/worktree-gc.mjs                 # 只报告
//   node ops/scripts/dev/worktree-gc.mjs --apply         # 执行回收
//   node ops/scripts/dev/worktree-gc.mjs --keep tmp/wt-  # 额外保留前缀（可多次）
//   node ops/scripts/dev/worktree-gc.mjs --offline       # 跳过远端 fetch
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, rmSync } from "node:fs";

/**
 * 安全删除：绝不进入 Windows 目录联接（junction）。
 *
 * 2026-12-10 事故：清理 `.claude/worktrees` 时用 `Remove-Item -Recurse -Force`，
 * 其中各 worktree 的 `node_modules` 是指向主工作树 `node_modules` 的 junction，
 * PowerShell 跟随了 junction，把**主工作树依赖整包删掉**，导致所有并行 agent 环境失效。
 *
 * 规则：lstat 判定为 symlink/junction → 只删链接本身（`cmd /c rmdir`，不递归）；
 * 普通目录才允许递归删除。
 */
function removePathSafely(target) {
  let st;
  try {
    st = lstatSync(target);
  } catch {
    return; // 不存在即视为完成
  }
  if (st.isSymbolicLink()) {
    execFileSync("cmd", ["/c", "rmdir", target], { stdio: "ignore" });
    return;
  }
  rmSync(target, { recursive: true, force: true });
}

const argv = process.argv.slice(2);
const APPLY = argv.includes("--apply");
const OFFLINE = argv.includes("--offline");
const ALLOW_LINKED = argv.includes("--allow-linked-node-modules");
const KEEPS = argv.reduce((acc, a, i) => (a === "--keep" && argv[i + 1] ? [...acc, argv[i + 1]] : acc), []);

const git = (args, cwd = process.cwd()) =>
  execFileSync("git", args, { encoding: "utf8", cwd, stdio: ["ignore", "pipe", "pipe"] }).trim();
const gitOk = (args, cwd = process.cwd()) => {
  try {
    git(args, cwd);
    return true;
  } catch {
    return false;
  }
};

function fetchOriginMainWithRetry() {
  if (OFFLINE) return;
  const ghGitPath = "ops/scripts/dev/gh-git.mjs";
  if (existsSync(ghGitPath)) {
    try {
      execFileSync("node", [ghGitPath, "fetch", "origin", "main"], { stdio: ["ignore", "pipe", "pipe"] });
      return;
    } catch {
      /* fallback to direct git with retry */
    }
  }
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      git(["fetch", "origin", "main"]);
      return;
    } catch (err) {
      if (attempt === 3) {
        console.warn(
          `[worktree-gc] warning: fetch origin/main failed (${String(err.message).slice(0, 120)}); using cached ref`,
        );
      }
    }
  }
}

function findSquashMergedPr(branchName, localHead) {
  try {
    const raw = execFileSync(
      "gh",
      ["pr", "list", "--head", branchName, "--state", "merged", "--limit", "3", "--json", "number,headRefOid"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const prs = JSON.parse(raw);
    return Array.isArray(prs) ? (prs.find((p) => p?.headRefOid === localHead) ?? null) : null;
  } catch {
    return null;
  }
}

fetchOriginMainWithRetry();

const porcelain = git(["worktree", "list", "--porcelain"]);
const trees = [];
let cur = null;
for (const line of porcelain.split("\n")) {
  if (line.startsWith("worktree ")) {
    if (cur) trees.push(cur);
    cur = { path: line.slice("worktree ".length) };
  } else if (line.startsWith("branch ") && cur) {
    cur.branch = line.slice("branch ".length);
  } else if (line === "detached" && cur) {
    cur.branch = null;
  }
}
if (cur) trees.push(cur);

const mainPath = trees[0]?.path ?? "";
const results = [];

for (const t of trees) {
  if (t.path === mainPath) continue;
  const norm = t.path.replace(/\\/g, "/");
  if (KEEPS.some((k) => norm.includes(k))) {
    results.push({ path: t.path, action: "keep", reason: "--keep match" });
    continue;
  }
  if (!t.branch) {
    results.push({ path: t.path, action: "keep", reason: "detached HEAD" });
    continue;
  }
  const branchName = t.branch.replace(/^refs\/heads\//, "");
  let dirty;
  try {
    dirty = git(["status", "--porcelain"], t.path);
  } catch {
    results.push({ path: t.path, action: "keep", reason: "无法读取状态" });
    continue;
  }
  if (dirty) {
    results.push({ path: t.path, action: "keep", reason: `dirty(${dirty.split("\n").length})` });
    continue;
  }
  let merged = gitOk(["merge-base", "--is-ancestor", `refs/heads/${branchName}`, "origin/main"]);
  if (!merged && !OFFLINE) {
    const localHead = git(["rev-parse", `refs/heads/${branchName}`]);
    if (findSquashMergedPr(branchName, localHead)) merged = true;
  }
  if (!merged) {
    results.push({ path: t.path, action: "keep", reason: "分支有未合并提交" });
    continue;
  }
  if (!APPLY) {
    results.push({ path: t.path, action: "would-remove", branch: branchName });
    continue;
  }
  // junction 守卫：node_modules 若是指向外部（如主工作树）的联接，默认**拒绝回收**，
  // 必须显式 --allow-linked-node-modules 才会先摘链接再删 worktree。
  let linkedNodeModules;
  try {
    linkedNodeModules = lstatSync(`${t.path}/node_modules`).isSymbolicLink();
  } catch {
    linkedNodeModules = false;
  }
  if (linkedNodeModules && !ALLOW_LINKED) {
    results.push({
      path: t.path,
      action: "keep",
      reason: "node_modules 是 junction（需 --allow-linked-node-modules）",
    });
    continue;
  }
  try {
    for (const junk of ["node_modules", "dist", ".wrangler"]) {
      removePathSafely(`${t.path}/${junk}`);
    }
    git(["worktree", "remove", "--force", t.path]);
    results.push({ path: t.path, action: "removed", branch: branchName });
  } catch (e) {
    results.push({ path: t.path, action: "failed", branch: branchName, error: String(e.message).slice(0, 200) });
  }
}

if (APPLY) {
  try {
    git(["worktree", "prune"]);
  } catch {
    /* ignore */
  }
}

const count = (a) => results.filter((r) => r.action === a).length;
for (const r of results) {
  if (r.action === "keep") continue;
  console.log(`${r.action.padEnd(13)} ${r.branch ?? ""}  ${r.path}`);
}
console.log(
  `\nsummary: total=${results.length} removed=${count("removed")} would-remove=${count("would-remove")} kept=${count("keep")} failed=${count("failed")}${APPLY ? "" : "  (dry-run; add --apply)"}`,
);

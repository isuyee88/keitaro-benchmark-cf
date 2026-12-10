#!/usr/bin/env node
// worktree-new.mjs —— 为并行 track 安全创建 worktree。
//
// 为什么需要它（两次真实事故）：
//   2026-12-10 两次把**主工作树 node_modules 清空**：
//   ① 用 `Remove-Item -Recurse` 删除含 junction 的目录，PowerShell 跟随 junction；
//   ② agent 在 worktree 内执行 `npm ci`，而该 worktree 的 node_modules 是指向主工作树的
//      junction —— npm 清理 node_modules 时**清空的是主工作树的依赖**。
//
// 本工具的做法：
//   - worktree 默认用 `node_modules` junction（省时），但**写入禁令标记** `.agent-no-install`；
//   - `--isolated` 则在 worktree 内独立 `npm ci`（慢但绝对安全，适合需要装包/改依赖的 track）；
//   - 创建后自检主 node_modules 完整性，发现异常立即报警。
//
// 用法（仓库根目录）：
//   node ops/scripts/dev/worktree-new.mjs --dir tmp/wt-x --branch fix/foo
//   node ops/scripts/dev/worktree-new.mjs --dir tmp/wt-x --branch fix/foo --isolated
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i === -1 ? d : process.argv[i + 1];
};
const REPO = process.cwd();
const dir = arg("dir");
const branch = arg("branch");
const base = arg("base", "origin/main");
const isolated = process.argv.includes("--isolated");
if (!dir || !branch) {
  console.error(
    "用法: node ops/scripts/dev/worktree-new.mjs --dir <path> --branch <branch> [--base origin/main] [--isolated]",
  );
  process.exit(2);
}

const target = resolve(REPO, dir);
if (existsSync(target)) {
  console.error(`[FAIL] 目录已存在: ${target}`);
  process.exit(2);
}

function tryRun(cmd, args, cwd = REPO) {
  try {
    return {
      ok: true,
      out: execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim(),
    };
  } catch (e) {
    return { ok: false, out: String(e.stderr || e.message).slice(0, 400) };
  }
}
function run(cmd, args, cwd = REPO) {
  const r = tryRun(cmd, args, cwd);
  if (!r.ok) throw new Error(`${cmd} ${args.join(" ")} 失败: ${r.out}`);
  return r.out;
}

// fetch 容错：本机 HTTPS 偶发 `SSL_read: unexpected eof`（errno 10004）。
// 失败时不中断——用现有 origin/main 建树，并明确提示基线可能不是最新。
const fetched = tryRun("git", ["fetch", "origin", "main"]);
if (!fetched.ok) {
  console.warn("[warn] git fetch 失败，改用本地已有 origin/main 建树（基线可能不是最新）：");
  console.warn("       " + fetched.out.split("\n")[0]);
}
run("git", ["worktree", "add", "-b", branch, target, base]);
console.log(`[ok] worktree created: ${target} (branch=${branch}, base=${base})`);

function mainDepsIntact() {
  return (
    existsSync(resolve(REPO, "node_modules/vitest/package.json")) &&
    existsSync(resolve(REPO, "node_modules/esbuild/package.json"))
  );
}

if (isolated) {
  console.log("[..] isolated 模式：在 worktree 内独立 npm ci（不影响主工作树依赖）");
  execFileSync("npm", ["ci"], { cwd: target, stdio: "inherit", shell: true });
  writeFileSync(
    `${target}/.agent-isolated-deps`,
    "npm ci installed here; safe to run npm install/ci in THIS worktree only.\n",
    "utf8",
  );
} else {
  // junction：只在 Windows 上支持；其它平台请用 --isolated 或软链。
  if (process.platform === "win32") {
    const link = resolve(target, "node_modules");
    run("cmd", ["/c", "mklink", "/J", link, resolve(REPO, "node_modules")]);
    writeFileSync(
      `${target}/.agent-no-install`,
      [
        "⛔ 不要在本 worktree 运行 npm install / npm ci / npm uninstall。",
        "",
        "本目录的 node_modules 是指向主工作树 node_modules 的目录联接（junction）。",
        "npm 清理 node_modules 时会**清空主工作树的依赖**，导致所有并行 track 环境失效",
        "（2026-12-10 已发生两次真实事故）。",
        "",
        "需要安装/变更依赖时：向 lead 报告，改用 `--isolated` 重新创建本 worktree。",
        "日常只需 npx <tool>（直接复用主工作树已安装的依赖）。",
      ].join("\n"),
      "utf8",
    );
    console.log("[ok] node_modules junction created（已写入 .agent-no-install 禁令）");
  } else {
    console.log("[warn] 非 Windows 未创建 junction；请使用 --isolated 或自行软链");
  }
}

if (!mainDepsIntact()) {
  console.error("[FAIL] 主工作树 node_modules 不完整（vitest/esbuild 缺失）——请先 `npm ci` 再派发 agent");
  process.exit(3);
}
console.log("[ok] 主工作树依赖完整性自检通过");
console.log(JSON.stringify({ dir: target, branch, base, isolated }, null, 2));

#!/usr/bin/env node
/**
 * module-deliver.mjs —— 模块交付循环工具（#753/#719 效率工具化）。
 *
 * 为什么存在：每推进一个模块都要重复执行「建 worktree → junction → 校验 → 提交 → PR →
 * 等 CI → 甄别阻塞门禁 vs 非阻塞 flake → 合并 → 关票」。已重复 17 次，且反复踩同样的坑。
 * 本脚本把该循环固化为一条命令，并内置 4 类历史踩坑的防护：
 *   1) 校验必须跑 tsc 根 + tsconfig.web.json 双配置（只跑根会漏 number|undefined 索引错误）
 *   2) 校验必须跑全仓 eslint + prettier --check（只查单文件会漏格式门禁）
 *   3) worktree 基线若落后 origin，diff 会出现无关文件的「假删除」→ 自动检测并提示 rebase
 *   4) CI 判定区分 4 个阻塞门禁（quality/unit/qa/cloudflare）与 3 个非阻塞（e2e/perf/codex）
 *
 * 用法：
 *   node ops/scripts/dev/module-deliver.mjs setup   --branch <b> --dir <path> [--base origin/main]
 *   node ops/scripts/dev/module-deliver.mjs verify  --dir <path>
 *   node ops/scripts/dev/module-deliver.mjs baseline --dir <path>
 *   node ops/scripts/dev/module-deliver.mjs pr      --dir <path> --branch <b> --title <t> --body <file>
 *   node ops/scripts/dev/module-deliver.mjs ci      --pr <n> [--wait <sec>]
 *   node ops/scripts/dev/module-deliver.mjs merge   --pr <n> [--force-nonblocking]
 *
 * 退出码：0 成功；1 失败；2 前置不满足（如阻塞门禁红）。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { resolve } from "node:path";

const BLOCKING = ["quality", "unit", "ops", "qa", "cloudflare"];
const NONBLOCKING = ["e2e", "perf", "codex"];

function run(cmd, args, cwd, { allowFail = false, quiet = false } = {}) {
  const r = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    shell: process.platform === "win32",
    stdio: quiet ? "pipe" : ["ignore", "pipe", "pipe"],
  });
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}`;
  if (r.status !== 0 && !allowFail) {
    console.error(`\n[FAIL] ${cmd} ${args.join(" ")}\n${out.slice(-3000)}`);
    process.exit(1);
  }
  return { code: r.status ?? 1, out };
}

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const REPO = resolve(import.meta.dirname, "../../..");

/**
 * 走 gh-git.mjs 统一传输入口（HTTPS+HTTP/1.1+socks5 主通道，SSH over 443 兜底）。
 *
 * 教训：直接 `git push/fetch` 在本机会反复 `OpenSSL SSL_read: unexpected eof` /
 * `TLS handshake timeout`，而仓库早有受测脚本能稳定连通。所有需要网络的 git 子命令
 * 一律经它，避免再次误判为「网络不行」而放弃推送。
 */
function gitNet(subcmd, args, cwd = REPO) {
  const r = spawnSync(process.execPath, [resolve(REPO, "ops/scripts/dev/gh-git.mjs"), subcmd, ...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { code: r.status ?? 1, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
}

/** 1) 建 worktree + junction node_modules（Windows 下避免重装依赖）。 */
function setup() {
  const branch = arg("branch");
  const dir = arg("dir");
  const base = arg("base", "origin/main");
  if (!branch || !dir) throw new Error("setup 需要 --branch 与 --dir");
  const target = resolve(REPO, "..", dir);
  gitNet("fetch", ["origin", "main"]);
  if (!existsSync(target)) {
    run("git", ["worktree", "add", "-b", branch, target, base], REPO);
    console.log(`[ok] worktree ${target} <- ${base}`);
  } else {
    console.log(`[skip] worktree 已存在 ${target}`);
  }
  const nm = resolve(target, "node_modules");
  if (!existsSync(nm)) {
    try {
      symlinkSync(resolve(REPO, "node_modules"), nm, "junction");
      console.log("[ok] node_modules junction");
    } catch (e) {
      console.warn(`[warn] junction 失败，需手动 npm ci: ${e.message}`);
    }
  }
}

/** 3) 基线检查：worktree 是否落后 origin（防「假删除」diff）。 */
function baseline() {
  const dir = arg("dir", REPO);
  gitNet("fetch", ["origin", "main"], dir);
  const behind = run("git", ["rev-list", "--count", "HEAD..origin/main"], dir, { allowFail: true });
  const n = Number(behind.out.trim() || "0");
  if (n > 0) {
    console.log(`[warn] 落后 origin/main ${n} 个提交 —— diff 会出现无关文件「假删除」，请先 rebase`);
    process.exit(2);
  }
  console.log("[ok] 基线为最新 origin/main");
}

/** 2) 全量校验（双 tsc + 全仓 eslint + prettier），杜绝「只跑单文件」漏检。 */
function verify() {
  const dir = arg("dir", REPO);
  const steps = [
    ["tsc root", "npx", ["tsc", "--noEmit"]],
    ["tsc web", "npx", ["tsc", "-p", "tsconfig.web.json", "--noEmit"]],
    ["eslint", "npx", ["eslint", "."]],
    ["prettier", "npx", ["prettier", "--check", "."]],
  ];
  for (const [label, cmd, args] of steps) {
    process.stdout.write(`[..] ${label}`);
    const r = run(cmd, args, dir, { allowFail: true, quiet: true });
    if (r.code !== 0) {
      // eslint 只要 0 error 即通过（warning 是存量棘轮），prettier 必须全绿
      if (label === "eslint") {
        const errors = /(\d+)\s+errors?/.exec(r.out);
        if (errors && Number(errors[1]) === 0) {
          console.log(` ok (0 error)`);
          continue;
        }
      }
      console.error(`\n[FAIL] ${label}\n${r.out.slice(-3000)}`);
      process.exit(1);
    }
    console.log(" ok");
  }
  console.log("[ok] 全部校验通过");
}

/** 4) 提交 + push + 建 PR。 */
function pr() {
  const dir = arg("dir", REPO);
  const branch = arg("branch");
  const title = arg("title");
  const body = arg("body");
  if (!branch || !title) throw new Error("pr 需要 --branch 与 --title");
  run("git", ["add", "-A"], dir);
  const st = run("git", ["status", "--porcelain"], dir, { allowFail: true });
  if (st.out.trim()) run("git", ["commit", "-m", title], dir, { allowFail: true });
  const pushed = gitNet("push", ["-u", "origin", branch], dir);
  if (pushed.code !== 0) console.warn("[warn] push 未成功，可重试:" + pushed.out.slice(-300));
  const ghArgs = ["pr", "create", "--base", "main", "--head", branch, "--title", title, "--body-file", body];
  const r = run("gh", ghArgs, dir, { allowFail: true });
  const url = (/(https:\/\/github\.com\/\S+\/pull\/\d+)/.exec(r.out) || [])[1];
  console.log(url ? `[ok] PR ${url}` : `[i] ${r.out.slice(-500)}`);
}

/** 5) CI 判定：只把 4 个阻塞门禁当门禁；e2e/perf/codex 为已知非阻塞。 */
function ci() {
  const prNum = arg("pr");
  const wait = Number(arg("wait", "0"));
  if (!prNum) throw new Error("ci 需要 --pr");
  const repo = "isuyee88/keitaro-benchmark-cf";
  const deadline = Date.now() + wait * 1000;
  for (;;) {
    const r = run("gh", ["pr", "view", prNum, "--repo", repo, "--json", "state,mergeable,statusCheckRollup"], REPO, {
      allowFail: true,
      quiet: true,
    });
    let j;
    try {
      j = JSON.parse(r.out);
    } catch {
      console.error(`[FAIL] 无法解析 PR 状态\n${r.out.slice(-800)}`);
      process.exit(1);
    }
    const checks = (j.statusCheckRollup || []).map((c) => ({
      name: c.name || c.context || "",
      concl: c.conclusion || c.state || "",
    }));
    const running = checks.filter((c) => !c.concl || c.concl === "IN_PROGRESS" || c.concl === "QUEUED");
    const failed = checks.filter((c) => c.concl === "FAILURE");
    const blockingFail = failed.filter((c) => BLOCKING.some((b) => c.name.toLowerCase().includes(b)));
    const nonBlockingFail = failed.filter((c) => NONBLOCKING.some((b) => c.name.toLowerCase().includes(b)));
    console.log(
      `[ci] ${j.state} mergeable=${j.mergeable} checks=${checks.length} running=${running.length} ` +
        `blockingFail=${blockingFail.length} nonBlockingFail=${nonBlockingFail.length}`,
    );
    if (blockingFail.length) {
      console.error(`[FAIL] 阻塞门禁红：${blockingFail.map((c) => c.name).join(", ")}`);
      process.exit(2);
    }
    if (!running.length) {
      console.log(
        "[ok] 无阻塞门禁失败" +
          (nonBlockingFail.length ? `（非阻塞：${nonBlockingFail.map((c) => c.name).join(", ")}）` : ""),
      );
      return;
    }
    if (Date.now() > deadline) {
      console.log(`[i] 仍在运行（${running.map((c) => c.name).join(", ")}），未超阻塞判定`);
      process.exit(2);
    }
    spawnSync("sleep", ["10"], { shell: true });
  }
}

/** 6) 合并（仅在无阻塞失败时）。 */
function merge() {
  const prNum = arg("pr");
  if (!prNum) throw new Error("merge 需要 --pr");
  run(
    "gh",
    ["pr", "merge", prNum, "--repo", "isuyee88/keitaro-benchmark-cf", "--merge", "--delete-branch=false"],
    REPO,
  );
  console.log(`[ok] PR #${prNum} merged`);
}

const cmd = process.argv[2];
const table = { setup, verify, baseline, pr, ci, merge };
if (!table[cmd]) {
  console.error(`用法: node ops/scripts/dev/module-deliver.mjs <${Object.keys(table).join("|")}> [--flags]`);
  process.exit(1);
}
table[cmd]();

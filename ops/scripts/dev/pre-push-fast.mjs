#!/usr/bin/env node
// pre-push-fast.mjs —— push 前置的快速门禁（秒级，不跑全量 vitest）。
//
// 背景：#331/本机。此前 pre-push 每次跑 full preflight（其中 `npm test` = 全量 vitest，
// 8 分钟量级且在这台慢机上偶发超时），导致 push 被反复卡死。真正的发布验收（完整五段
// preflight + 业务 stage + deploy 核验）仍由 deploy 唯一入口承担；push 只需证明「格式/类型/
// 内部脚本自检」通过，避免把全量单测搬到每次 push 上。
//
// 这里只做三件快事：
//   1) lint（含格式）
//   2) typecheck
//   3) hermetic 的 ops 脚本自检（排除真实远端冒烟：cloudflare-readonly / codex-mcp-smoke /
//      prod-smoke / prod-verify / worker-domain-reconcile——这些在 deploy/verify 边界才跑，
//      免得 push 时受网络抖动影响）。
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readdirSync } from "node:fs";

const ROOT = dirname(fileURLToPath(import.meta.url));
// git 钩子环境 PATH 很窄，npm/npm.cmd 常找不到；用本仓库 node_modules 里的 npm-cli.js 显式调用（同 stage-verify）。
const npmCli = join(dirname(process.execPath), "node_modules/npm/bin/npm-cli.js");
const fail = (cmd) => {
  console.error(`[pre-push-fast] FAIL ${cmd}`);
  process.exit(1);
};
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: false });
  if (r.error || r.status !== 0) fail(`${cmd} ${args.join(" ")}`);
};

run(process.execPath, [npmCli, "run", "lint"]);
run(process.execPath, [npmCli, "run", "typecheck"]);

const LIVE_SMOKE_TESTS = new Set([
  "ops/scripts/dev/cloudflare-readonly.test.mjs",
  "ops/scripts/dev/codex-mcp-smoke.test.mjs",
  "ops/scripts/dev/prod-smoke.test.mjs",
  "ops/scripts/dev/prod-verify.test.mjs",
  "ops/scripts/dev/worker-domain-reconcile.test.mjs",
]);
const scripts = readdirSync("ops/scripts", { recursive: true })
  .filter((path) => path.endsWith(".test.mjs"))
  .sort()
  .map((path) => join("ops/scripts", path))
  .filter((path) => !LIVE_SMOKE_TESTS.has(path));
// 并发上限 4（#562）：默认并发 = CPU 核数（本机 22），多 worktree 会话同时 push 时
// 子进程总数 oversubscribe CPU，spawn 真实本地服务/探针的测试（Miniflare workerd、latency-probe、
// ae-timeseries 等）在墙钟超时/计数断言上间歇误报。实测：default×2 并发会话复现超时失败；
// 每会话 conc4×2 并发×2 轮全绿，且单会话耗时与默认相当（瓶颈是最慢文件，不是并行度）。
const r = spawnSync(process.execPath, ["--test", "--test-concurrency=4", ...scripts], { stdio: "inherit" });
if (r.error || r.status !== 0) fail("hermetic ops scripts");

console.log("[pre-push-fast] OK");

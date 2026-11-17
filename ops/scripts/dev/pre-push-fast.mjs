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
import { readdirSync } from "node:fs";
import { join } from "node:path";

const NPM = process.platform === "win32" ? "npm.cmd" : "npm";
const fail = (cmd) => {
  console.error(`[pre-push-fast] FAIL ${cmd}`);
  process.exit(1);
};
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { stdio: "inherit", shell: false });
  if (r.error || r.status !== 0) fail(`${cmd} ${args.join(" ")}`);
};

run(NPM, ["run", "lint"]);
run(NPM, ["run", "typecheck"]);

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
const r = spawnSync(process.execPath, ["--test", ...scripts], { stdio: "inherit" });
if (r.error || r.status !== 0) fail("hermetic ops scripts");

console.log("[pre-push-fast] OK");

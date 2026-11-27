#!/usr/bin/env node
// pre-push-fast.mjs —— push 前置门禁；完整 exact-HEAD 收据可复用，不跑全量 vitest。
//
// 背景：#331/本机。此前 pre-push 每次跑 full preflight（其中 `npm test` = 全量 vitest，
// 8 分钟量级且在这台慢机上偶发超时），导致 push 被反复卡死。真正的发布验收（完整五段
// preflight + 业务 stage + deploy 核验）仍由 deploy 唯一入口承担；push 只需证明「格式/类型/
// 内部脚本自检」通过，避免把全量单测搬到每次 push 上。
//
// 干净 HEAD/tree 的本地与 common-dir 完整收据 JSON 内容一致，且 hook 待推送提交相同时，
// 只读复用已完成的五段检查；不发布 status、不生成收据。--full 强制执行下列检查。
// 缺失或不匹配时只做三项检查：
//   1) lint（含格式）
//   2) typecheck
//   3) hermetic 的 ops 脚本自检（排除真实远端冒烟：cloudflare-readonly / codex-mcp-smoke /
//      prod-smoke / prod-verify / worker-domain-reconcile——这些在 deploy/verify 边界才跑，
//      免得 push 时受网络抖动影响）。
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { readFileSync, readdirSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { validReceipt } from "./preflight-evidence.mjs";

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

const flags = new Set(process.argv.slice(2));
for (const flag of flags) {
  if (!["--hook", "--full"].includes(flag)) {
    console.error(`[pre-push-fast] Unknown option: ${flag}`);
    process.exit(1);
  }
}
const gitEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
const git = (...args) => {
  const r = spawnSync("git", args, { encoding: "utf8", env: gitEnv, windowsHide: true, timeout: 10000 });
  if (r.error || r.signal || r.status !== 0) throw new Error("Git identity unavailable");
  return r.stdout.trim();
};
function canReusePreflight() {
  try {
    const head = git("rev-parse", "HEAD"),
      tree = git("rev-parse", "HEAD^{tree}");
    if (![head, tree].every((value) => /^[a-f0-9]{40}$/.test(value))) return false;
    if (git("status", "--porcelain", "--untracked-files=normal")) return false;
    if (flags.has("--hook")) {
      const refs = readFileSync(0, "utf8").trim().split(/\r?\n/);
      if (
        !refs.length ||
        refs.some((line) => {
          const match = line.match(/^(\S+) ([a-f0-9]{40}) (refs\/\S+) ([a-f0-9]{40})$/);
          if (!match) return true;
          return match[1] === "(delete)" ? match[2] !== "0".repeat(40) : match[2] !== head;
        })
      )
        return false;
    }
    const local = readFileSync(resolve(git("rev-parse", "--git-path", "local-preflight.json")));
    const archived = readFileSync(
      resolve(git("rev-parse", "--git-common-dir"), "local-release-evidence", head, "preflight.json"),
    );
    const receipt = JSON.parse(local),
      archive = JSON.parse(archived);
    // The existing archive writer adds a trailing LF; compare all JSON data, not display formatting.
    if (!isDeepStrictEqual(receipt, archive) || !validReceipt(receipt, head, tree)) return false;
    // Receipt reuse is read-only and never certifies edits made while identity was being checked.
    return (
      git("rev-parse", "HEAD") === head &&
      git("rev-parse", "HEAD^{tree}") === tree &&
      !git("status", "--porcelain", "--untracked-files=normal")
    );
  } catch {
    return false;
  }
}
if (!flags.has("--full") && canReusePreflight()) {
  console.log("[pre-push-fast] Reusing complete preflight for clean exact HEAD/tree and matching archive");
  process.exit(0);
}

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
  .map((path) => join("ops/scripts", path).replaceAll("\\", "/"))
  .filter((path) => !LIVE_SMOKE_TESTS.has(path));
// 并发上限 4（#562）：默认并发 = CPU 核数（本机 22），多 worktree 会话同时 push 时
// 子进程总数 oversubscribe CPU，spawn 真实本地服务/探针的测试（Miniflare workerd、latency-probe、
// ae-timeseries 等）在墙钟超时/计数断言上间歇误报。实测：default×2 并发会话复现超时失败；
// 每会话 conc4×2 并发×2 轮全绿，且单会话耗时与默认相当（瓶颈是最慢文件，不是并行度）。
const r = spawnSync(process.execPath, ["--test", "--test-concurrency=4", ...scripts], { stdio: "inherit" });
if (r.error || r.status !== 0) fail("hermetic ops scripts");

console.log("[pre-push-fast] OK");

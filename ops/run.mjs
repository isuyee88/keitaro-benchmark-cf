#!/usr/bin/env node
// ops/run.mjs —— track 仓部署/运维统一入口（生产部署唯一入口）。
// 语义：staging 先行，prod promote 仅当 staging 全绿。dev 裸 `wrangler deploy` 被 .claude/hooks 硬拦。
// 用法：
//   node ops/run.mjs deploy staging            # → workers.dev，证明链路+AE 入账+TTFB
//   node ops/run.mjs deploy prod               # → 绑 p.isuyee.com/*（高风险，需 staging 全绿，人工确认）
//   node ops/run.mjs d1 migrate staging|prod   # → wrangler d1 migrations apply --remote
//   node ops/run.mjs health <base>             # curl /api/health 200
// 详见 ops/runbook/deploy.md。
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import readline from "node:readline";
import {
  captureReleaseTarget,
  createCaptureWrangler,
  revokeCaptureRelease,
} from "./scripts/ci/progression-capture-release.mjs";

// Windows .cmd shim 经 shell true；GH runner（Linux）无 .cmd——按平台分流（R6，CI-4 首跑实证 #77）。
// Linux: node_modules/.bin/wrangler 是 POSIX 脚本，经 shell true 亦可，但直接走 npx 更稳（无 shim 差异）。
const WRANGLER =
  process.platform === "win32" ? resolve("node_modules/.bin/wrangler.cmd") : resolve("node_modules/.bin/wrangler");
const rest = process.argv.slice(2); // 去掉 node run.mjs
const cmd = rest[0];
const arg = rest[1];

function runArgs(args) {
  // 打印命令 + 执行；非 0 退出码抛错。
  console.log("> wrangler " + args.join(" "));
  try {
    const out = execFileSync(WRANGLER, args, {
      encoding: "utf8",
      stdio: ["inherit", "inherit", "inherit"],
      shell: true,
    });
    return out;
  } catch (e) {
    // execFileSync 失败时抛 e.status 非 0；直接让进程退出并带上错误信息
    console.error("[run] wrangler failed:", e.message || e);
    process.exit(e.status || 1);
  }
}

async function deployStaging() {
  // ① 部署前自检：确保 wrangler.jsonc 已填真实资源 id（无 PLACEHOLDER）
  const cfg = readFileSync("wrangler.jsonc", "utf8");
  if (/PLACEHOLDER/i.test(cfg)) {
    console.error("[deploy] wrangler.jsonc 仍含 PLACEHOLDER——先补真实资源 id（见 ops/runbook/deploy.md §3）");
    process.exit(10);
  }
  // ② 本地门禁：typecheck + test 先过
  console.log("> npm run typecheck");
  execFileSync("npm", ["run", "typecheck"], { stdio: "inherit", shell: true });
  console.log("> npm test");
  execFileSync("npm test", [], { stdio: "inherit", shell: true });
  // ③ 前端 + Worker 构建（@cloudflare/vite-plugin 产出 dist/**/wrangler.json；deploy 自动使用它）
  console.log("> npm run build");
  execFileSync("npm", ["run", "build"], { stdio: "inherit", shell: true });
  // ③b F05 包体门禁：entry JS gzip 超预算直接中止（不靠人肉看构建输出）
  console.log("> npm run check:bundle");
  execFileSync("npm", ["run", "check:bundle"], { stdio: "inherit", shell: true });
  // Staging changes the same Worker/D1 as production; old business capture must close before either deploy.
  const { unstable_readConfig } = await import("wrangler");
  const target = captureReleaseTarget(unstable_readConfig({ config: resolve("wrangler.jsonc") }));
  const runCapture = createCaptureWrangler();
  await revokeCaptureRelease(target, runCapture);
  // ④ 部署到 workers.dev（ENVIRONMENT=staging）
  runArgs(["deploy", "--var", "ENVIRONMENT:staging"]);
  console.log(
    "[deploy] staging 完成。验证：node ops/run.mjs health https://keitaro-benchmark-cf.staging.suyee88.workers.dev",
  );
}

async function deployProd() {
  // prod 是高风险：要求 staging 先部署过（至少提示确认），且不自动绑域，留交人工。
  // 本入口只负责 deploy --var ENVIRONMENT:prod；自定义域绑定由 runbook 显式命令完成。
  console.warn(
    "[deploy] prod 部署为高风险操作。请确认已满足：\n  - staging 全绿（health 200 + /c 302 + AE 入账）\n  - 已人工审阅变更\n  继续请输入 'prod-ok'",
  );
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  await new Promise((resolveAnswer, rejectAnswer) =>
    rl.question("确认输入 prod-ok > ", async (ans) => {
      if (ans.trim() !== "prod-ok") {
        console.error("[deploy] 未确认，中止 prod 部署");
        process.exit(3);
      }
      rl.close();
      try {
        console.log("> npm run build");
        execFileSync("npm", ["run", "build"], { stdio: "inherit", shell: true });
        console.log("> npm run check:bundle");
        execFileSync("npm", ["run", "check:bundle"], { stdio: "inherit", shell: true });
        const { unstable_readConfig } = await import("wrangler");
        const target = captureReleaseTarget(unstable_readConfig({ config: resolve("wrangler.jsonc") }));
        const runCapture = createCaptureWrangler();
        await revokeCaptureRelease(target, runCapture);
        runArgs(["deploy", "--var", "ENVIRONMENT:prod"]);
        console.log(
          "[deploy] prod worker 已更新；业务采集保持关闭，须由精确版本发布验收登记后再显式启用。自定义域绑定另按 ops/runbook/deploy.md §6 人工执行。",
        );
        resolveAnswer();
      } catch (error) {
        rejectAnswer(error);
      }
    }),
  );
}

function d1Migrate(env) {
  // 单 worker + ENVIRONMENT var 切环境（无 [env.staging] 块），远程 D1 迁移只 apply 一次、无 --env。
  if (env === "preview") {
    // CI-4（#77）：Worker Previews 共享预发库，走官方专用迁移配置
    // （wrangler.preview-migrations.jsonc ↔ wrangler.jsonc previews.d1_databases 同一物理库）。
    runArgs(["d1", "migrations", "apply", "--remote", "PREVIEW_DB", "--config", "wrangler.preview-migrations.jsonc"]);
    return;
  }
  runArgs(["d1", "migrations", "apply", "--remote", "keitaro-benchmark-db"]);
}

async function health(base) {
  const r = await fetch(base + "/api/health");
  const body = await r.text();
  console.log(`[health] ${base} → ${r.status} ${body.slice(0, 200)}`);
  process.exitCode = r.status === 200 ? 0 : 1;
}

try {
  if (cmd === "deploy") {
    if (!arg) throw new Error("deploy 需指定环境 staging|prod");
    if (arg === "staging") await deployStaging();
    else if (arg === "prod") await deployProd();
    else throw new Error("deploy 环境须为 staging 或 prod，got: " + arg);
  } else if (cmd === "d1") {
    const d1sub = rest[1]; // "migrate"
    const env = rest[2];
    if (d1sub !== "migrate" || (env !== "staging" && env !== "prod" && env !== "preview")) {
      throw new Error("d1 migrate 用法: node ops/run.mjs d1 migrate <staging|prod|preview>");
    }
    if (env === "prod") throw new Error("prod D1 迁移需人工确认（settings ask）——请确认后直接 wrangler d1 并审阅结果");
    d1Migrate(env);
  } else if (cmd === "health") {
    if (!arg) throw new Error("health 需 base url");
    await health(String(arg));
  } else {
    console.log(`ops/run.mjs 用法：
  node ops/run.mjs deploy staging
  node ops/run.mjs deploy prod
  node ops/run.mjs d1 migrate staging|prod
  node ops/run.mjs health <base>`);
  }
} catch (e) {
  console.error("[run] " + e.message);
  process.exit(2);
}

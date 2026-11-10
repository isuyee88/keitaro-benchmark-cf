#!/usr/bin/env node
// ops/run.mjs —— track 仓部署/运维入口；人工发布复用 GitHub Actions 的同一完整发布管线。
// staging 与 prod 共享 Worker，不作为独立预发环境；预发验收使用 PR Preview。
// 用法：
//   node ops/run.mjs deploy staging|prod       # → exact-main/PR gate → 同一云端部署/验收/回滚
//   node ops/run.mjs d1 migrate staging|prod   # → expand-only 守卫 → 共享生产 D1 apply
//   node ops/run.mjs health <base>             # curl /api/health 200
// 详见 ops/runbook/deploy.md。
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import readline from "node:readline";
import { guardedMigration, manualRelease } from "./scripts/dev/manual-release.mjs";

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

async function deployShared(target) {
  if (target === "staging")
    console.warn("[deploy] staging 与生产共享 Worker，统一走 main 的生产发布管线。预览使用 PR Preview。");
  console.warn("[deploy] 将核验当前 main 的 PR/CI 证据，并派发同一云端发布、验收和回滚管线。继续请输入 prod-ok。");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((done) => rl.question("确认输入 prod-ok > ", done));
  rl.close();
  if (answer.trim() !== "prod-ok") {
    console.error("[deploy] 未确认，中止 prod 部署");
    process.exit(3);
  }
  const result = await manualRelease();
  console.log(`[deploy] 发布管线通过 ${result.sha}：${result.url}`);
}

function d1Migrate(env) {
  return guardedMigration(env, {
    runNode: (args) => execFileSync(process.execPath, args, { stdio: "inherit", shell: false }),
    runWrangler: runArgs,
  });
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
    if (arg === "staging") await deployShared("staging");
    else if (arg === "prod") await deployShared("prod");
    else throw new Error("deploy 环境须为 staging 或 prod，got: " + arg);
  } else if (cmd === "d1") {
    const d1sub = rest[1]; // "migrate"
    const env = rest[2];
    if (d1sub !== "migrate" || (env !== "staging" && env !== "prod" && env !== "preview")) {
      throw new Error("d1 migrate 用法: node ops/run.mjs d1 migrate <staging|prod|preview>");
    }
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

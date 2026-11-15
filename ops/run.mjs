#!/usr/bin/env node
// ops/run.mjs —— 受保护的本地发布/运维入口；GitHub 仅保留代码和 PR。
// staging 与 prod 共享 Worker，本地远程联调负责阶段验证。
// 用法：
//   node ops/run.mjs deploy staging|prod [--yes] # → exact-main/PR/local evidence → Cloudflare
//   node ops/run.mjs confirm-upload <release-uuid> [--observe] [--yes]
//   node ops/run.mjs recover-rollback <release-uuid> [--yes]  # 只读核实人工恢复；补写 rollback 证据与恢复索引
//   node ops/run.mjs d1 migrate staging|prod   # → expand-only 守卫 → 共享生产 D1 apply
//   node ops/run.mjs health <base>             # curl /api/health 200
// 详见 ops/runbook/local-release.md。
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import readline from "node:readline";
import { guardedMigration, manualRelease } from "./scripts/dev/manual-release.mjs";
import { parseUploadConfirmationArgs } from "./scripts/dev/local-upload-confirmation.mjs";

const WRANGLER = resolve("node_modules/wrangler/bin/wrangler.js");
const rest = process.argv.slice(2); // 去掉 node run.mjs
const cmd = rest[0];
const arg = rest[1];

function runArgs(args) {
  // 打印命令 + 执行；非 0 退出码抛错。
  console.log("> wrangler " + args.join(" "));
  try {
    const out = execFileSync(process.execPath, [WRANGLER, ...args], {
      encoding: "utf8",
      stdio: ["inherit", "inherit", "inherit"],
      shell: false,
      windowsHide: true,
    });
    return out;
  } catch (e) {
    // execFileSync 失败时抛 e.status 非 0；直接让进程退出并带上错误信息
    console.error("[run] wrangler failed:", e.message || e);
    process.exit(e.status || 1);
  }
}

async function deployShared(target) {
  if (target === "staging") console.warn("[deploy] staging 与生产共享 Worker，使用同一受保护的本地发布入口。");
  if (rest.slice(2).some((flag) => flag !== "--yes") || rest.filter((flag) => flag === "--yes").length > 1)
    throw new Error("deploy 仅支持 --yes 确认参数，所有发布门禁仍必须通过。");
  console.warn("[deploy] 将核验 main、已合并 PR、本地真实联调与产物证据，再发布并执行最小只读核验。");
  if (!rest.includes("--yes")) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise((done) => rl.question("确认输入 prod-ok > ", done));
    rl.close();
    if (answer.trim() !== "prod-ok") {
      console.error("[deploy] 未确认，中止 prod 部署");
      process.exit(3);
    }
  }
  const result = await manualRelease();
  console.log(`[deploy] 本地发布通过 ${result.sha}；version=${result.version_id}；release=${result.releaseId}`);
}

async function confirmUpload(args) {
  const input = parseUploadConfirmationArgs(args);
  if (!input.yes && !input.observe) {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise((done) =>
      rl.question("确认执行一次生产验收及 capture 注册，输入 confirm-upload-ok > ", done),
    );
    rl.close();
    if (answer.trim() !== "confirm-upload-ok") throw new Error("confirmation_not_approved");
  }
  const { confirmUploadedRelease } = await import("./scripts/dev/local-upload-confirmation-adapter.mjs");
  const result = await confirmUploadedRelease(input);
  console.log(
    `[confirm-upload] ${result.kind}；version=${result.context.expectedRemote.versionId}；release=${input.releaseId}；evidence=${result.evidenceSha256}`,
  );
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
  } else if (cmd === "confirm-upload") {
    await confirmUpload(rest.slice(1));
  } else if (cmd === "recover-rollback") {
    if (!rest.includes("--yes")) throw new Error("recover-rollback 需要 --yes 明确确认");
    const releaseId = rest.slice(1).find((a) => !a.startsWith("--"));
    const { recoverRollback } = await import("./scripts/dev/recover-rollback.mjs");
    const result = await recoverRollback({ releaseId });
    console.log(`[recover-rollback] ${result.kind}`);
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
  node ops/run.mjs confirm-upload <original-release-uuid> [--observe] [--yes]
  node ops/run.mjs recover-rollback <release-uuid> [--yes]
  node ops/run.mjs d1 migrate staging|prod
  node ops/run.mjs health <base>`);
  }
} catch (e) {
  console.error("[run] " + e.message);
  process.exit(2);
}

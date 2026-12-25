#!/usr/bin/env node
// ops/run.mjs —— 受保护的本地发布/运维入口；GitHub 仅保留代码和 PR。
// staging 与 prod 共享 Worker，本地远程联调负责阶段验证。
// 用法：
//   node ops/run.mjs deploy staging|prod [--yes] [--bypass] # strict default; bypass skips evidence gates only
//   node ops/run.mjs confirm-upload <release-uuid> [--observe] [--yes]
//   node ops/run.mjs recover-rollback <release-uuid> [--yes]  # 只读核实人工恢复；补写 rollback 证据与恢复索引
//   node ops/run.mjs verify-reader-floor <original-release-uuid> --yes # #453 固定现役部署只读补证
//   node ops/run.mjs d1 migrate staging|prod   # → expand-only 守卫 → 共享生产 D1 apply
//   node ops/run.mjs health <base>             # curl /api/health 200
// 详见 ops/runbook/local-release.md。
import { execFileSync, spawnSync } from "node:child_process";
import { resolve } from "node:path";
import readline from "node:readline";
import { guardedMigration, manualRelease } from "./scripts/dev/manual-release.mjs";
import { parseUploadConfirmationArgs } from "./scripts/dev/local-upload-confirmation.mjs";
import { parseDeployFlags } from "./scripts/dev/deploy-cli.mjs";
import { builtArtifactSha256 } from "./scripts/dev/local-deploy.mjs";
import { syncDeployAdminWorker } from "./scripts/dev/sync-admin-worker-deploy.mjs";
import {
  gitCommonDir,
  archiveRelease,
  readArchive,
  listArchives,
  syncToR2,
  resolveReleaseId,
} from "./scripts/dev/release-evidence-archive.mjs";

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

function npmRun(script) {
  const result = spawnSync(process.platform === "win32" ? "npm.cmd" : "npm", ["run", script], {
    stdio: "inherit",
    shell: process.platform === "win32",
    windowsHide: true,
  });
  if (result.status !== 0) throw new Error(`npm run ${script} failed (exit ${result.status})`);
}

async function deployShared(target) {
  if (target === "staging") console.warn("[deploy] staging 与生产共享 Worker，使用同一受保护的本地发布入口。");
  const { yes, bypass } = parseDeployFlags(rest.slice(2));
  if (bypass) {
    console.warn(
      "[deploy] BYPASS 模式：跳过本地 preflight/stage/floor 证据门禁；仍执行 main/PR、D1、DO、上传、健康与 capture。",
    );
  } else {
    console.warn("[deploy] STRICT 模式：核验 main、已合并 PR、本地真实联调与产物证据。");
  }
  if (!yes) {
    const phrase = bypass ? "bypass-prod-ok" : "prod-ok";
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise((done) => rl.question(`确认输入 ${phrase} > `, done));
    rl.close();
    if (answer.trim() !== phrase) {
      console.error("[deploy] 未确认，中止 prod 部署");
      process.exit(3);
    }
  }
  const result = await manualRelease({
    bypass,
    buildArtifact: () => {
      npmRun("build");
      npmRun("check:bundle");
      return builtArtifactSha256();
    },
    bypassReasons: bypass ? ["operator explicitly passed --bypass"] : [],
  });
  console.log(
    `[deploy] ${bypass ? "BYPASS" : "STRICT"} 发布通过 ${result.sha}；version=${result.version_id}；release=${result.releaseId}`,
  );
  // 双 Worker 资产对齐：用本次刚构建的同一份 dist/client 同步发布 Worker B（keitaro-benchmark-admin），
  // 避免 Worker A `/assets/*` 与 Worker B `index.html` 哈希漂移导致后台白屏。
  const adminSync = syncDeployAdminWorker({
    sha: result.sha,
    releaseId: result.releaseId,
    runWrangler: runArgs,
  });
  if (!adminSync.skipped) {
    console.log(`[deploy] Worker B（keitaro-benchmark-admin）已使用同一 dist/client 同步发布（sha=${result.sha}）`);
  }
  // issue #1196：deploy 成功后把最新发布证据归档到可同步位置（纯增量，不改门禁判定）。
  try {
    const archived = archiveRelease({ common: gitCommonDir(), releaseId: result.releaseId });
    console.log(
      `[deploy] 证据已归档 → ${archived.archiveDir}；treeSha256=${archived.manifest.treeSha256}（可用 ops/run.mjs evidence read ${result.releaseId} 回读）`,
    );
  } catch (e) {
    console.warn(`[deploy] 发布证据归档失败（不影响部署结果）：${e.message}`);
  }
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
  } else if (cmd === "verify-reader-floor") {
    const { parseReaderFloorRecoveryArgs } = await import("./scripts/dev/local-reader-floor-recovery.mjs");
    const { verifyReaderFloor } = await import("./scripts/dev/local-reader-floor-recovery-adapter.mjs");
    const result = await verifyReaderFloor(parseReaderFloorRecoveryArgs(rest.slice(1)));
    console.log(`[verify-reader-floor] ${result.outcome}; kind=${result.kind}; evidence=${result.evidenceSha256}`);
  } else if (cmd === "evidence") {
    const common = gitCommonDir();
    const esub = rest[1];
    const eargs = rest.slice(2);
    if (esub === "archive") {
      const releaseId = resolveReleaseId({ common, releaseId: eargs.find((a) => !a.startsWith("--")) ?? "latest" });
      const r = archiveRelease({ common, releaseId });
      console.log(`[evidence] ${r.manifest.count} 个文件 → ${r.archiveDir}；treeSha256=${r.manifest.treeSha256}`);
    } else if (esub === "list") {
      for (const id of listArchives({ common })) console.log(id);
    } else if (esub === "read") {
      const releaseId = eargs.find((a) => !a.startsWith("--"));
      if (!releaseId) throw new Error("evidence read 需 <releaseId>");
      console.log(JSON.stringify(readArchive({ common, releaseId }), null, 2));
    } else if (esub === "sync") {
      const bucket = eargs.find((a) => a.startsWith("--r2-bucket="))?.split("=")[1];
      const prefix = eargs.find((a) => a.startsWith("--r2-prefix="))?.split("=")[1] ?? "release-evidence";
      const releaseId = resolveReleaseId({ common, releaseId: eargs.find((a) => !a.startsWith("--")) });
      const r = syncToR2({ common, releaseId, bucket, prefix, cwd: process.cwd() });
      if (r.skipped) console.warn(`[evidence] sync 跳过：${r.reason}`);
      else console.log(`[evidence] 已同步 ${r.objects.length} 个对象到 ${r.bucket}`);
    } else {
      throw new Error(
        "evidence 用法: archive <id|latest> | list | read <id> | sync <id> [--r2-bucket=NAME] [--r2-prefix=PREFIX]",
      );
    }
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
  node ops/run.mjs deploy staging [--yes] [--bypass]
  node ops/run.mjs deploy prod [--yes] [--bypass]
  node ops/run.mjs confirm-upload <original-release-uuid> [--observe] [--yes]
  node ops/run.mjs recover-rollback <release-uuid> [--yes]
  node ops/run.mjs verify-reader-floor <original-release-uuid> --yes
  node ops/run.mjs d1 migrate staging|prod
  node ops/run.mjs evidence archive <releaseId|latest>   # 归档发布证据到可同步位置（含 MANIFEST/treeSha256）
  node ops/run.mjs evidence list                         # 列出已归档 release
  node ops/run.mjs evidence read <releaseId>             # 回读/校验归档（供 CI exact-receipt 核验）
  node ops/run.mjs evidence sync <releaseId> [--r2-bucket=NAME] [--r2-prefix=PREFIX]
  node ops/run.mjs health <base>`);
  }
} catch (e) {
  console.error("[run] " + e.message);
  process.exit(2);
}

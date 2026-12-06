#!/usr/bin/env node
// live-sync.mjs —— 上线健康核对 + 落后自愈（用户 2026-12-06「没部署成功」事故的常态工具化）。
// 对比 /api/health 实际部署 tag 与 origin/main；落后时报告（默认只读），--apply 触发一次 deploy。
// 用法：
//   node ops/scripts/dev/live-sync.mjs           只读：报 live 与 origin/main 是否一致（不一致 exit 1）
//   node ops/scripts/dev/live-sync.mjs --apply   落后时 dispatch 一次 deploy.yml（回滚由 #999 自愈兜底）
// 依赖网络与 GitHub API；不写 Worker/D1/KV，只读远端 + 可选触发部署。
import { execSync } from "node:child_process";

const HEALTH = process.env.HEALTH_URL ?? "https://p.isuyee.com/api/health";
const REMOTE = process.env.GIT_REMOTE ?? "origin";
const apply = process.argv.includes("--apply");

function sh(cmd) {
  return execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

async function main() {
  const mainSha = sh(`git ls-remote ${REMOTE} refs/heads/main`).split(/\s+/)[0];
  if (!/^[0-9a-f]{40}$/.test(mainSha)) {
    console.error(`cannot resolve ${REMOTE}/main sha`);
    process.exit(2);
  }

  let live = "";
  try {
    const r = await fetch(HEALTH, { signal: AbortSignal.timeout(20000) });
    const m = /"tag":"(gh-[0-9a-f]+)/.exec((await r.text()) ?? "");
    live = m?.[1] ?? "";
  } catch {
    /* live unreachable — treat as unknown */
  }

  const want = `gh-${mainSha}`;
  const synced = live === want;
  console.log(`origin/main: ${mainSha}`);
  console.log(`live /api/health tag: ${live || "(unreachable)"}`);

  if (synced) {
    console.log("LIVE == MAIN  (sync ok)");
    process.exit(0);
  }

  console.log("LIVE != MAIN  (deploy lag/absent)");
  if (!apply) {
    console.log("re-run with --apply to dispatch a deploy of latest main (or rely on #999 self-heal).");
    process.exit(1);
  }
  console.log("dispatching: gh workflow run deploy.yml");
  try {
    sh("gh workflow run deploy.yml");
    console.log("deploy dispatched; monitor /api/health for the new tag.");
    process.exit(0);
  } catch (e) {
    console.error("dispatch failed:", String(e.message ?? e));
    process.exit(2);
  }
}

main().catch((e) => {
  console.error("live-sync error:", e);
  process.exit(2);
});

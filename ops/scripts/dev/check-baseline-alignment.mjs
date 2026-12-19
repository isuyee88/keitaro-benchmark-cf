#!/usr/bin/env node
/**
 * ops/scripts/dev/check-baseline-alignment.mjs —— 「动手前先对齐基线」可重复检查。
 *
 * 目标：在任何实施/发布前，一次性回答三个问题：
 *   1) 本仓 checkout 是否等于 GitHub `origin/main`（本地 ref 是否落后/超前）；
 *   2) `origin/main` 是否等于**线上生产版本**（`https://<base>/api/health` 的 `cloudflareVersion.tag`）；
 *   3) 生产 D1 迁移链与仓库 `migrations/` 的关系（可选；需 CLOUDFLARE_API_TOKEN）。
 *
 * 判定（fail-closed，任一不满足即非 0）：
 *   - 本地 refs/heads/main != origin/main → drift（落后或多出提交都需要人工先对齐）；
 *   - 生产 tag != `gh-<origin/main sha>` → 说明线上版本与主线不一致（需发布或排查）；
 *   - 迁移：远程存在本地缺失（库外改动）→ drift；本地存在远程缺失 → pending（正常，发布时由
 *     `ops/run.mjs deploy` 的 drift+migrate 步骤应用；AGENTS §4 禁止直连远端 `d1 migrations apply`）。
 *
 * 退出码：0 对齐 / 1 漂移 / 2 基础设施错误（网络、JSON 解析、wrangler 不可用）。
 *
 * 用法：
 *   node ops/scripts/dev/check-baseline-alignment.mjs
 *   node ops/scripts/dev/check-baseline-alignment.mjs --json
 *   node ops/scripts/dev/check-baseline-alignment.mjs --base https://p.isuyee.com --no-migrations
 *   HTTPS_PROXY=http://127.0.0.1:7897 node ops/scripts/dev/check-baseline-alignment.mjs
 */
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { resolve } from "node:path";

import { resolveToolPaths } from "./net-env.mjs";

const DEFAULT_BASE = "https://p.isuyee.com";
const DB = "keitaro-benchmark-db";

/** 从 `/api/health` 的 tag (`gh-<40 hex>`) 提取 commit sha；缺失/异常返回 null。 */
export function parseHealthTag(payload) {
  const tag = payload?.cloudflareVersion?.tag;
  if (typeof tag !== "string") return null;
  const match = /^gh-([0-9a-f]{40})$/.exec(tag.trim());
  return match ? match[1] : null;
}

/**
 * 对齐判定（纯函数，便于单测）：输入本地 ref/main、origin/main、生产 sha 与迁移集合。
 * @returns {{ aligned: boolean, drift: string[], pending: string[], notes: string[] }}
 */
export function evaluateAlignment(input) {
  const drift = [];
  const pending = [];
  const notes = [];
  const { localMain, originMain, prodSha, remoteMigrations, localMigrations } = input;

  if (!originMain) drift.push("origin/main 不可解析（fetch 失败或仓库状态异常）");
  if (localMain && originMain && localMain !== originMain) {
    drift.push(`本地 main ${localMain.slice(0, 8)} != origin/main ${originMain.slice(0, 8)}`);
  }
  if (originMain && prodSha && prodSha !== originMain) {
    drift.push(`生产版本 ${prodSha.slice(0, 8)} != origin/main ${originMain.slice(0, 8)}`);
  } else if (originMain && !prodSha) {
    notes.push("生产 health 未提供可解析的 gh-<sha> tag（或未检查）");
  } else if (originMain && prodSha === originMain) {
    notes.push(`生产版本已对齐 origin/main ${originMain.slice(0, 8)}`);
  }

  if (remoteMigrations && localMigrations) {
    const localSet = new Set(localMigrations);
    const remoteSet = new Set(remoteMigrations);
    const remoteAhead = remoteMigrations.filter((name) => !localSet.has(name));
    const localAhead = localMigrations.filter((name) => !remoteSet.has(name));
    if (remoteAhead.length) drift.push(`远程已应用但仓库缺失：${remoteAhead.join(", ")}`);
    if (localAhead.length) pending.push(...localAhead);
    if (!remoteAhead.length && !localAhead.length) notes.push("D1 迁移链与仓库完全同步");
  } else if (remoteMigrations === null) {
    notes.push("D1 迁移链未核验（缺少 CLOUDFLARE_API_TOKEN 或已 --no-migrations）");
  }

  return { aligned: drift.length === 0, drift, pending, notes };
}

function arg(name, fallback = "") {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

function runGit(args) {
  const r = spawnSync("git", args, { encoding: "utf8", shell: false, windowsHide: true });
  return r.status === 0 ? (r.stdout || "").trim() : null;
}

/** 读取远程 d1_migrations；token/wrangler 缺失返回 null（未核验，不算 drift）。 */
function readRemoteMigrations() {
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) return { state: "unverified", reason: "CLOUDFLARE_API_TOKEN 未配置" };
  const { wranglerBin } = resolveToolPaths();
  const r = spawnSync(
    process.execPath,
    [wranglerBin, "d1", "execute", DB, "--remote", "--json", "--command", "SELECT name FROM d1_migrations ORDER BY id"],
    { encoding: "utf8", shell: false, windowsHide: true },
  );
  if (r.status !== 0) {
    return {
      state: "error",
      reason: `wrangler d1 execute 失败（exit ${r.status}）：${((r.stdout || "") + (r.stderr || "")).slice(0, 400)}`,
    };
  }
  const match = (r.stdout || "").match(/\[[\s\S]*\]/);
  if (!match) return { state: "error", reason: "无法解析 wrangler --json 输出" };
  try {
    const payload = JSON.parse(match[0]);
    const rows = Array.isArray(payload) ? payload[0].results : payload.results;
    return { state: "ok", names: rows.map((row) => row.name) };
  } catch (error) {
    return { state: "error", reason: `JSON 解析失败：${error instanceof Error ? error.message : String(error)}` };
  }
}

async function readProdSha(base) {
  try {
    const response = await fetch(`${base}/api/health`, { signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return { state: "error", reason: `health HTTP ${response.status}` };
    return { state: "ok", sha: parseHealthTag(await response.json()) };
  } catch (error) {
    return { state: "error", reason: `health 请求失败：${error instanceof Error ? error.message : String(error)}` };
  }
}

async function main() {
  const json = process.argv.includes("--json");
  const base = arg("base", process.env.PROD_BASE || DEFAULT_BASE);
  const noMigrations = process.argv.includes("--no-migrations");

  runGit(["fetch", "origin", "main"]);
  const originMain = runGit(["rev-parse", "origin/main"]);
  const localMain = runGit(["rev-parse", "refs/heads/main"]);
  const head = runGit(["rev-parse", "HEAD"]);
  const branch = runGit(["rev-parse", "--abbrev-ref", "HEAD"]);

  const prod = await readProdSha(base);
  const migrations = noMigrations ? { state: "unverified", reason: "--no-migrations" } : readRemoteMigrations();
  let localMigrations;
  try {
    localMigrations = readdirSync(resolve("migrations"))
      .filter((file) => file.endsWith(".sql"))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    localMigrations = null;
  }

  const verdict = evaluateAlignment({
    localMain,
    originMain,
    prodSha: prod.state === "ok" ? prod.sha : null,
    remoteMigrations: migrations.state === "ok" ? migrations.names : null,
    localMigrations,
  });

  const report = {
    checkedAt: new Date().toISOString(),
    base,
    checkout: { branch, head, localMain, originMain },
    production: prod,
    migrations: {
      state: migrations.state,
      ...(migrations.reason ? { reason: migrations.reason } : {}),
      remoteCount: migrations.state === "ok" ? migrations.names.length : null,
      localCount: localMigrations?.length ?? null,
    },
    verdict,
  };

  if (json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    const line = (label, value) => console.log(`${label.padEnd(16)} ${value}`);
    line("checkout", `${branch ?? "?"} @ ${(head ?? "?").slice(0, 8)}`);
    line("local main", (localMain ?? "?").slice(0, 8));
    line("origin/main", (originMain ?? "?").slice(0, 8));
    line(
      "prod version",
      prod.state === "ok" ? `${(prod.sha ?? "unparseable").slice(0, 8)} (${base})` : `unverified（${prod.reason}）`,
    );
    line(
      "migrations",
      migrations.state === "ok"
        ? `remote ${migrations.names.length} / local ${localMigrations?.length ?? "?"}`
        : `unverified（${migrations.reason}）`,
    );
    for (const note of verdict.notes) console.log(`  · ${note}`);
    for (const item of verdict.pending) console.log(`  · pending（发布时由 ops/run.mjs deploy 应用）: ${item}`);
    for (const item of verdict.drift) console.error(`  ✗ drift: ${item}`);
    console.log(verdict.aligned ? "\n✅ 基线已对齐" : "\n❌ 基线漂移：先对齐再动手");
  }

  process.exit(verdict.aligned ? 0 : 1);
}

if (
  import.meta.url === `file://${process.argv[1]?.replace(/\\/g, "/")}` ||
  process.argv[1]?.endsWith("check-baseline-alignment.mjs")
) {
  main().catch((error) => {
    console.error(`[baseline] 基础设施错误：${error instanceof Error ? error.message : String(error)}`);
    process.exit(2);
  });
}

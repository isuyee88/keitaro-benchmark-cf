#!/usr/bin/env node
// ops/scripts/ci/cf-bindings-audit.mjs
// Cloudflare 全模块最佳实践静态审计 + 只读远端诊断：
//   - D1 数据库（prod/preview ID 隔离、migrations_dir、单调迁移序列）
//   - KV 命名空间（3 命名空间齐全、prod/preview ID 零冲突）
//   - Analytics Engine & 统计分析（CLICK_AE / PROGRESSION_AE / ANALYTICS_SQL 齐全且 dataset 隔离）
//   - Workers 缓存与关键开关（CLICK_CONFIG_CACHE_TTL / CLICK_ID_FORMAT / observability 齐备）
//   - 可选 --remote：通过 Cloudflare REST API（纯 fetch，无额外 CLI 依赖）只读核验 D1/KV/AE 与 /api/health
//
// 用法：
//   node ops/scripts/ci/cf-bindings-audit.mjs [--remote] [--non-blocking] [--out cf-audit.json]

import { appendFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const REQUIRED_KV_BINDINGS = ["DOMAIN_CONFIG_CACHE", "LANDING_PAGE_CACHE", "IP_DB_CACHE"];
const REQUIRED_AE_BINDINGS = ["CLICK_AE", "PROGRESSION_AE"];
const REQUIRED_DO_CLASSES = ["UniqueShard", "ClickContextShard", "GlobalUniqueShard"];
const REQUIRED_CACHE_VARS = ["CLICK_CONFIG_CACHE_TTL", "CLICK_ID_FORMAT", "OUTBOUND_SUBID_MODE"];

export function stripJsonc(raw) {
  let out = "";
  let inString = false;
  let escape = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        out += ch;
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      out += ch;
      if (escape) escape = false;
      else if (ch === "\\") escape = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      out += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 1;
      continue;
    }
    out += ch;
  }

  return out.replace(/,\s*([}\]])/g, "$1");
}

export function auditWranglerConfig(config, migrationFiles = []) {
  const issues = [];
  const summary = { d1: {}, kv: {}, analytics: {}, durableObjects: {}, cacheAndObs: {} };
  const previews = config.previews || {};

  // 1. D1
  const prodD1 = config.d1_databases?.[0];
  const prevD1 = previews.d1_databases?.[0];
  if (!prodD1?.database_id || !prevD1?.database_id) {
    issues.push("D1: prod 或 preview 缺少 database_id");
  } else if (prodD1.database_id === prevD1.database_id) {
    issues.push("D1: prod 与 preview 共用同一个 database_id（物理未隔离）");
  }
  if (!prodD1?.migrations_dir) {
    issues.push("D1: prod 缺少 migrations_dir 配置");
  }
  let prevSeq = -1;
  for (const f of [...migrationFiles].sort()) {
    const m = /^(\d{4})_/.exec(f);
    if (!m) {
      issues.push(`D1: 迁移文件名不符合 4 位前缀规范: ${f}`);
      continue;
    }
    const n = Number(m[1]);
    if (n <= prevSeq) issues.push(`D1: 迁移编号非严格单调递增: ${f}`);
    prevSeq = n;
  }
  summary.d1 = {
    prodId: prodD1?.database_id ?? null,
    previewId: prevD1?.database_id ?? null,
    migrationsCount: migrationFiles.length,
  };

  // 2. KV
  const prodKv = new Map((config.kv_namespaces || []).map((k) => [k.binding, k.id]));
  const prevKv = new Map((previews.kv_namespaces || []).map((k) => [k.binding, k.id]));
  for (const b of REQUIRED_KV_BINDINGS) {
    const pId = prodKv.get(b);
    const vId = prevKv.get(b);
    if (!pId || !vId) issues.push(`KV: ${b} 在 prod 或 preview 缺失`);
    else if (pId === vId) issues.push(`KV: ${b} 的 prod 与 preview ID 相同（物理未隔离）`);
  }
  summary.kv = { prodCount: prodKv.size, previewCount: prevKv.size };

  // 3. Analytics Engine
  const prodAe = new Map((config.analytics_engine_datasets || []).map((a) => [a.binding, a.dataset]));
  const prevAe = new Map((previews.analytics_engine_datasets || []).map((a) => [a.binding, a.dataset]));
  for (const b of REQUIRED_AE_BINDINGS) {
    const pDs = prodAe.get(b);
    const vDs = prevAe.get(b);
    if (!pDs || !vDs) issues.push(`Analytics Engine: ${b} 在 prod 或 preview 缺失`);
    else if (pDs === vDs) issues.push(`Analytics Engine: ${b} 的 prod 与 preview dataset 相同`);
  }
  if (config.analytics?.binding !== "ANALYTICS_SQL" || previews.analytics?.binding !== "ANALYTICS_SQL") {
    issues.push("Analytics: prod 或 preview 缺少 ANALYTICS_SQL binding");
  }
  summary.analytics = { prodDatasets: [...prodAe.values()], previewDatasets: [...prevAe.values()] };

  // 4. Durable Objects
  const prodDo = new Set((config.durable_objects?.bindings || []).map((d) => d.class_name));
  const prevDo = new Set((previews.durable_objects?.bindings || []).map((d) => d.class_name));
  for (const cls of REQUIRED_DO_CLASSES) {
    if (!prodDo.has(cls) || !prevDo.has(cls)) {
      issues.push(`DO: ${cls} 在 prod 或 preview 缺失`);
    }
  }
  summary.durableObjects = { classes: [...prodDo] };

  // 5. Workers Cache, Vars & Observability
  const prodVars = config.vars || {};
  const prevVars = previews.vars || {};
  for (const k of REQUIRED_CACHE_VARS) {
    if (!prodVars[k]) issues.push(`Vars/Cache: prod 缺少 ${k}`);
    if (!prevVars[k]) issues.push(`Vars/Cache: preview 缺少 ${k}`);
  }
  if (prodVars.CLICK_CONFIG_CACHE_TTL !== prevVars.CLICK_CONFIG_CACHE_TTL) {
    issues.push(
      `Vars/Cache: CLICK_CONFIG_CACHE_TTL 不一致 (prod=${prodVars.CLICK_CONFIG_CACHE_TTL}, preview=${prevVars.CLICK_CONFIG_CACHE_TTL})`,
    );
  }
  if (config.observability?.enabled !== true || config.observability?.redact_query_string !== true) {
    issues.push("Observability: 未启用或未开启 redact_query_string");
  }
  summary.cacheAndObs = {
    ttlSeconds: prodVars.CLICK_CONFIG_CACHE_TTL ?? null,
    observability: Boolean(config.observability?.enabled),
  };

  // 6. Edge Security & Preview Isolation (#1749 Phase 1)
  if (config.workers_dev !== false) {
    issues.push("EdgeSecurity: 生产必须显式设置 workers_dev: false（防止绕过自定义域 WAF）");
  }
  if (prodVars.TRACKER_ORIGIN && prevVars.TRACKER_ORIGIN && prodVars.TRACKER_ORIGIN === prevVars.TRACKER_ORIGIN) {
    issues.push(`PreviewIsolation: preview.vars.TRACKER_ORIGIN 与生产相同 (${prevVars.TRACKER_ORIGIN})`);
  }
  const prodFlagshipIds = new Set((config.flagship || []).map((f) => f.app_id).filter(Boolean));
  for (const pf of previews.flagship || []) {
    if (pf.app_id && prodFlagshipIds.has(pf.app_id)) {
      issues.push(`PreviewIsolation: preview.flagship app_id 与生产冲突 (${pf.app_id})`);
    }
  }
  const prodRateLimitIds = new Set((config.ratelimits || []).map((r) => String(r.namespace_id || "")).filter(Boolean));
  for (const pr of previews.ratelimits || []) {
    const nsId = String(pr.namespace_id || "");
    if (nsId && prodRateLimitIds.has(nsId)) {
      issues.push(`PreviewIsolation: preview.ratelimits ${pr.name} namespace_id 与生产冲突 (${nsId})`);
    }
  }

  return { ok: issues.length === 0, issues, summary };
}

async function cfApiJson(url, token) {
  const res = await fetch(url, {
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    signal: AbortSignal.timeout(12_000),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status} non-JSON`);
  }
  if (!res.ok || json.success === false) {
    const msg = json.errors?.[0]?.message || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return json.result;
}

async function runRemoteProbes(config, env) {
  const accountId = env.CLOUDFLARE_ACCOUNT_ID;
  const token = env.CLOUDFLARE_API_TOKEN;
  const results = [];

  // Health endpoint (public)
  try {
    const origin = config.vars?.TRACKER_ORIGIN || "https://p.isuyee.com";
    const r = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(10_000) });
    const body = await r.json();
    const ver =
      typeof body.cloudflareVersion === "string"
        ? body.cloudflareVersion
        : (body.cloudflareVersion?.tag ?? body.cloudflareVersion?.id ?? "?");
    results.push({
      module: "worker-health",
      ok: r.ok && body.status === "ok",
      detail: `status=${body.status} db=${body.db ?? "?"} version=${ver}`,
    });
  } catch (err) {
    results.push({ module: "worker-health", ok: false, detail: err.message });
  }

  if (!accountId || !token) {
    results.push({
      module: "cf-api",
      ok: true,
      skipped: true,
      detail: "CLOUDFLARE_API_TOKEN/ACCOUNT_ID 未配置，跳过远端 API 探测",
    });
    return results;
  }

  // D1 read-only check
  const d1Id = config.d1_databases?.[0]?.database_id;
  if (d1Id) {
    try {
      const r = await cfApiJson(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${d1Id}`,
        token,
      );
      results.push({ module: "d1-remote", ok: true, detail: `name=${r.name} num_tables=${r.num_tables ?? "?"}` });
    } catch (err) {
      results.push({ module: "d1-remote", ok: false, detail: err.message });
    }
  }

  // KV read-only check
  for (const kv of config.kv_namespaces || []) {
    try {
      const r = await cfApiJson(
        `https://api.cloudflare.com/client/v4/accounts/${accountId}/storage/kv/namespaces/${kv.id}/keys?limit=10`,
        token,
      );
      results.push({ module: `kv-${kv.binding}`, ok: Array.isArray(r), detail: `reachable (sampleKeys=${r.length})` });
    } catch (err) {
      results.push({ module: `kv-${kv.binding}`, ok: false, detail: err.message });
    }
  }

  // Analytics Engine read-only SQL check
  const aeDs = config.analytics_engine_datasets?.[0]?.dataset;
  if (aeDs) {
    try {
      const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}`, "content-type": "text/plain" },
        body: `SELECT 1 AS readable FROM ${aeDs} WHERE timestamp > NOW() - INTERVAL '1' MINUTE LIMIT 1 FORMAT JSON`,
        signal: AbortSignal.timeout(12_000),
      });
      results.push({ module: "analytics-engine-sql", ok: r.ok, detail: `HTTP ${r.status} (${aeDs})` });
    } catch (err) {
      results.push({ module: "analytics-engine-sql", ok: false, detail: err.message });
    }
  }

  return results;
}

function renderMarkdown(audit, remoteResults) {
  const lines = ["## Cloudflare Modules Audit", ""];
  lines.push(`- **Offline Config & Bindings Audit**: ${audit.ok ? "PASS" : "FAIL"}`);
  lines.push(
    `- **D1 Migrations**: ${audit.summary.d1.migrationsCount} files | **Cache TTL**: ${audit.summary.cacheAndObs.ttlSeconds}s`,
  );
  if (audit.issues.length > 0) {
    lines.push("", "### Issues Found");
    for (const issue of audit.issues) lines.push(`- ${issue}`);
  }
  if (remoteResults.length > 0) {
    lines.push("", "### Remote Read-Only Probes", "", "| Module | Status | Detail |", "|---|---|---|");
    for (const r of remoteResults) {
      const st = r.skipped ? "SKIPPED" : r.ok ? "PASS" : "FAIL";
      lines.push(`| ${r.module} | ${st} | ${r.detail} |`);
    }
  }
  return lines.join("\n") + "\n";
}

async function main() {
  const argv = process.argv.slice(2);
  const remote = argv.includes("--remote");
  const nonBlocking = argv.includes("--non-blocking");
  const outIdx = argv.indexOf("--out");
  const outPath = outIdx !== -1 && argv[outIdx + 1] ? resolve(argv[outIdx + 1]) : "";

  const config = JSON.parse(stripJsonc(readFileSync(resolve("wrangler.jsonc"), "utf8")));
  const migrations = readdirSync(resolve("migrations")).filter((f) => f.endsWith(".sql"));
  const audit = auditWranglerConfig(config, migrations);
  const remoteResults = remote ? await runRemoteProbes(config, process.env) : [];

  const md = renderMarkdown(audit, remoteResults);
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  }
  if (outPath) {
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, JSON.stringify({ audit, remoteResults }, null, 2));
  }

  const remoteOk = remoteResults.every((r) => r.ok || r.skipped);
  if (!nonBlocking && (!audit.ok || !remoteOk)) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error("[cf-bindings-audit] fatal:", err);
    process.exit(1);
  });
}

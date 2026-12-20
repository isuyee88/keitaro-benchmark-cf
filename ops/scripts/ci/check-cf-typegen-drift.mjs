#!/usr/bin/env node
// ops/scripts/ci/check-cf-typegen-drift.mjs
// #1749 Phase 3B：校验 wrangler.jsonc 绑定/变量与 worker-configuration.d.ts 的漂移（棘轮门禁）。
// 任何在 wrangler.jsonc 中新增的 binding/var 若未同步至 worker-configuration.d.ts（npm run cf:typegen），将直接阻断。

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { stripJsonc } from "./cf-bindings-audit.mjs";

/**
 * 存量历史漂移棘轮白名单（只减不增：执行 npm run cf:typegen 刷新后请清空此集合）。
 */
export const LEGACY_UNSYNCED_BINDINGS = new Set([
  "LANDING_MEDIA",
  "LIVECFG_R2_US",
  "LIVECFG_R2_EU",
  "LIVECFG_R2_AP",
  "RUM_AE",
  "RUM_RATE_LIMITER",
  "ADMIN_WRITE_RATE_LIMITER",
  "FLAGS",
  "LIVECFG_TIERED_ORIGIN",
  "LIVECFG_TIERED_ORIGIN_US",
  "LIVECFG_TIERED_ORIGIN_EU",
  "LIVECFG_TIERED_ORIGIN_AP",
  "CF_ZONE_ID",
  "EDGE_FP_INJECTION",
  "OUTBOUND_ATTRIBUTION_MODE",
  "CONFIG_SELECTOR_SWR_SEC",
  "CONFIG_PREWARM_ACTIVE_WINDOW_HOURS",
  "BACKFILL_CONVERSION_INTERVAL_MIN",
  "SLO_CLICK_P95_MS",
  "SLO_CACHE_HIT_PCT",
  "SLO_ROLLUP_FRESHNESS_MS",
  "RUM_SUMMARY_WINDOW_HOURS",
  "IPDB_GENERATION_TTL_SEC",
  "IPDB_ASN_MISSING_TTL_SEC",
  "IPDB_BUCKET_CACHE_TTL_SEC",
  "CLICK_IPDB_READ_MODE",
  "IPDB_REBUILD_INTERVAL_HOURS",
  "IPDB_FLAT_L0_TTL_SEC",
  "IPDB_FLAT_L0_SWR_SEC",
  "IPDB_FLAT_CACHE_MAX_AGE_SEC",
  "IPDB_FLAT_CACHE_SWR_SEC",
  "BOT_IPDB_SYNC_BUDGET_MS",
  "RETENTION_ADMIN_LOGS_DAYS",
  "RETENTION_CONTEXT_DAYS",
  "RETENTION_STATUS_HISTORY_DAYS",
  "RETENTION_ROLLUP_DAYS",
  "CLICK_KERNEL_MODE",
  "CLICK_KERNEL_CANARY_CAMPAIGNS",
  "CLICK_KERNEL_BLOCKED_OFFERS",
  "POSTBACK_STATUS_MODE",
  "POSTBACK_OPTIONAL_TID",
]);

export function extractExpectedWranglerBindings(cfg) {
  const expected = new Set();
  for (const x of cfg.d1_databases || []) if (x.binding) expected.add(x.binding);
  for (const x of cfg.kv_namespaces || []) if (x.binding) expected.add(x.binding);
  for (const x of cfg.r2_buckets || []) if (x.binding) expected.add(x.binding);
  for (const x of cfg.analytics_engine_datasets || []) if (x.binding) expected.add(x.binding);
  for (const x of cfg.durable_objects?.bindings || []) if (x.name) expected.add(x.name);
  for (const x of cfg.ratelimits || []) if (x.name) expected.add(x.name);
  for (const x of cfg.flagship || []) if (x.binding) expected.add(x.binding);
  if (cfg.version_metadata?.binding) expected.add(cfg.version_metadata.binding);
  if (cfg.analytics?.binding) expected.add(cfg.analytics.binding);
  for (const k of Object.keys(cfg.vars || {})) expected.add(k);
  return expected;
}

export function extractDeclaredEnvBindings(dtsContent) {
  const match = String(dtsContent ?? "").match(/interface\s+(?:__BaseEnv_Env|Env)\s*\{([\s\S]*?)\n\}/);
  if (!match) {
    throw new Error("无法在 worker-configuration.d.ts 中定位 Env 接口声明");
  }
  return new Set([...match[1].matchAll(/^\s*([A-Z0-9_]+)\s*:/gm)].map((m) => m[1]));
}

export function checkCfTypegenDrift({ wranglerConfig, dtsContent, allowedLegacyMissing = LEGACY_UNSYNCED_BINDINGS }) {
  const expected = extractExpectedWranglerBindings(wranglerConfig);
  const declared = extractDeclaredEnvBindings(dtsContent);
  const newMissing = [];
  const legacyMissing = [];

  for (const key of [...expected].sort()) {
    if (declared.has(key)) continue;
    if (allowedLegacyMissing.has(key)) legacyMissing.push(key);
    else newMissing.push(key);
  }

  return {
    ok: newMissing.length === 0,
    expectedCount: expected.size,
    declaredCount: declared.size,
    newMissing,
    legacyMissing,
  };
}

function main() {
  const wranglerConfig = JSON.parse(stripJsonc(readFileSync(resolve("wrangler.jsonc"), "utf8")));
  const dtsContent = readFileSync(resolve("worker-configuration.d.ts"), "utf8");
  const res = checkCfTypegenDrift({ wranglerConfig, dtsContent });

  if (!res.ok) {
    console.error(
      "[check:typegen-drift] FAIL: 检测到 wrangler.jsonc 新增绑定/变量未同步至 worker-configuration.d.ts：",
    );
    for (const k of res.newMissing) console.error(`  - ${k}`);
    console.error("请运行 `npm run cf:typegen` 并提交更新后的 worker-configuration.d.ts。");
    process.exitCode = 1;
    return;
  }
  console.log(
    `[check:typegen-drift] PASS (expected=${res.expectedCount}, declared=${res.declaredCount}, legacyRatchet=${res.legacyMissing.length})`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}

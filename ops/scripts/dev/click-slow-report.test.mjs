import assert from "node:assert/strict";
import test from "node:test";

import {
  TUNABLES_KEYS,
  analyzeClicks,
  buildMarkdownReport,
  classifySlowRow,
  summarizeTunables,
} from "./click-slow-report.mjs";

let seq = 0;
function row({
  timestamp = "2026-12-14 00:00:00",
  campaign = "65",
  workerMs = 200,
  configMs = 10,
  ipdbWaitMs = 5,
  cfgSrc = "l1",
  firstClick = true,
  isBot = "0",
  httpStatus = 302,
} = {}) {
  seq += 1;
  return {
    timestamp,
    campaign,
    workerMs,
    configMs,
    uniqueMs: 0,
    capacityMs: 0,
    httpStatus,
    schema: 8,
    clickId: `click-${seq}`,
    offerId: "1",
    flowId: "1",
    landingId: "",
    country: "US",
    isBot,
    reqCtx: JSON.stringify({ colo: "LAX" }),
    ctx: JSON.stringify({
      ...(cfgSrc ? { cfgSrc } : {}),
      workerVersion: "v1",
      performance: { ipdb_wait_ms: ipdbWaitMs, isolate_first_click: firstClick },
    }),
  };
}

test("classifySlowRow classifies by dominant component", () => {
  assert.equal(classifySlowRow({ workerMs: 200, configMs: 10, ipdbWaitMs: 150, campaign: "65" }), "ipdb_wait");
  assert.equal(classifySlowRow({ workerMs: 200, configMs: 150, ipdbWaitMs: 5, campaign: "65" }), "config_read");
  assert.equal(classifySlowRow({ workerMs: 200, configMs: 10, ipdbWaitMs: 5, campaign: "59" }), "kernel_residual");
  assert.equal(classifySlowRow({ workerMs: 200, configMs: 10, ipdbWaitMs: 5, campaign: "65" }), "other_residual");
});

test("analyzeClicks filters strictly above threshold and aggregates classes/campaigns/cfgSrc", () => {
  const rows = [
    row({ timestamp: "2026-12-14 10:00:00", campaign: "65", workerMs: 50, cfgSrc: "l1" }),
    row({ timestamp: "2026-12-14 09:00:00", campaign: "65", workerMs: 150, cfgSrc: "memo" }),
    row({
      timestamp: "2026-12-14 08:00:00",
      campaign: "65",
      workerMs: 400,
      configMs: 10,
      ipdbWaitMs: 300,
      cfgSrc: "l1",
    }),
    row({
      timestamp: "2026-12-14 07:00:00",
      campaign: "61",
      workerMs: 300,
      configMs: 250,
      ipdbWaitMs: 0,
      cfgSrc: "kv",
    }),
    row({
      timestamp: "2026-12-14 06:00:00",
      campaign: "59",
      workerMs: 500,
      configMs: 10,
      ipdbWaitMs: 5,
      cfgSrc: null,
      isBot: "1",
    }),
    row({
      timestamp: "2026-12-14 05:00:00",
      campaign: "65",
      workerMs: 180,
      configMs: 10,
      ipdbWaitMs: 5,
      cfgSrc: "memo",
      firstClick: false,
    }),
  ];
  const a = analyzeClicks(rows, { thresholdMs: 150 });
  assert.equal(a.total, 6);
  assert.equal(a.window.from, "2026-12-14 05:00:00");
  assert.equal(a.window.to, "2026-12-14 10:00:00");
  assert.equal(a.slow.count, 4);
  assert.equal(a.slow.rows[0].workerMs, 500);
  assert.deepEqual(a.slow.byClass, {
    ipdb_wait: 1,
    config_read: 1,
    kernel_residual: 1,
    other_residual: 1,
  });
  assert.deepEqual(a.slow.byCampaign, { 65: 2, 61: 1, 59: 1 });
  assert.equal(a.slow.rows.find((r) => r.workerMs === 400).residualMs, 90);
  assert.equal(a.all.cfgSrc.l1, 2);
  assert.equal(a.all.cfgSrc.memo, 2);
  assert.equal(a.all.cfgSrc.kv, 1);
  assert.equal(a.all.cfgSrc["(kernel)"], 1);
  assert.equal(a.all.firstClick.true.n, 5);
  assert.equal(a.all.firstClick.false.n, 1);
});

test("buildMarkdownReport contains summary, config snapshot and slow rows", () => {
  const rows = [
    row({ workerMs: 400, campaign: "65", ipdbWaitMs: 300 }),
    row({ workerMs: 50, campaign: "65", ipdbWaitMs: 0 }),
  ];
  const a = analyzeClicks(rows);
  const config = summarizeTunables({
    flags: [
      {
        key: "runtime-tunables",
        enabled: true,
        default_variation: "v",
        variations: { v: { configCacheTtlSeconds: 300 } },
      },
    ],
    workerVars: { CLICK_CONFIG_CACHE_TTL: "3600", CONFIG_SELECTOR_EDGE_TTL_SEC: "30" },
  });
  const md = buildMarkdownReport(a, { title: "T", config });
  assert.match(md, /# T/);
  assert.match(md, /1\/2（50%）/);
  assert.match(md, /ipdb_wait/);
  assert.match(md, /缓存配置复核/);
  assert.match(md, /runtime-tunables 缺键/);
  assert.match(md, /\| 2026-12-14 00:00:00 \| 65 \| 400 \| ipdb_wait/);
});

test("summarizeTunables reports flagship overrides, env fallbacks and missing keys", () => {
  const runtimeValue = {
    configCacheTtlSeconds: 300,
    contentKvCacheTtlSeconds: 86400,
    selectorEdgeTtlSeconds: 30,
    configSelectorMemoMs: 5000,
    configSelectorSwrSeconds: 30,
    capacityHighWatermarkTtlSeconds: 15,
    ipdbGenerationTtlSeconds: 86400,
    ipdbBucketCacheTtlSeconds: 86400,
    flowClickCountTtlMs: 5000,
  };
  const flags = [
    { key: "runtime-tunables", enabled: true, default_variation: "v", variations: { v: runtimeValue } },
    {
      key: "click-kernel-routing",
      enabled: true,
      default_variation: "v",
      variations: { v: { mode: "canary", canaryCampaignIds: ["59"] } },
    },
  ];
  const workerVars = {
    CLICK_CONFIG_CACHE_TTL: "3600",
    CLICK_CONFIG_KV_CACHE_TTL_SEC: "86400",
    CONFIG_SELECTOR_EDGE_TTL_SEC: "30",
    CONFIG_SELECTOR_MEMO_MS: "5000",
    CONFIG_SELECTOR_SWR_SEC: "30",
    CAPACITY_HIGH_WATERMARK_TTL_SEC: "15",
    IPDB_GENERATION_TTL_SEC: "86400",
    IPDB_BUCKET_CACHE_TTL_SEC: "86400",
    FLOW_CLICK_COUNT_TTL_MS: "5000",
  };
  const summary = summarizeTunables({ flags, workerVars });
  assert.deepEqual(summary.missingTunables, ["l0TtlMs"]);
  const byKey = Object.fromEntries(summary.tunables.map((t) => [t.key, t]));
  assert.equal(byKey.configCacheTtlSeconds.effective, 300);
  assert.equal(byKey.configCacheTtlSeconds.source, "flagship");
  assert.equal(byKey.configCacheTtlSeconds.envValue, 3600);
  assert.equal(byKey.l0TtlMs.effective, 15000);
  assert.equal(byKey.l0TtlMs.source, "default");
  assert.deepEqual(summary.kernelRouting.value, { mode: "canary", canaryCampaignIds: ["59"] });

  const envOnly = summarizeTunables({
    flags: [{ key: "runtime-tunables", enabled: true, default_variation: "v", variations: { v: {} } }],
    workerVars: { CLICK_CONFIG_CACHE_TTL: "3600", IPDB_BUCKET_CACHE_TTL_SEC: "3600" },
  });
  const envByKey = Object.fromEntries(envOnly.tunables.map((t) => [t.key, t]));
  assert.equal(envByKey.configCacheTtlSeconds.effective, 3600);
  assert.equal(envByKey.configCacheTtlSeconds.source, "env");
  assert.equal(envByKey.ipdbBucketCacheTtlSeconds.effective, 3600);
  assert.equal(envByKey.l0TtlMs.source, "default");
  assert.equal(envOnly.missingTunables.length, TUNABLES_KEYS.length);
});

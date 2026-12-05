import assert from "node:assert/strict";
import test from "node:test";
import {
  BENCHMARKS,
  cacheHitRecap,
  computePercentiles,
  formatSummaryMarkdown,
  parseCacheCohorts,
  parseTelemetryArgs,
} from "./perf-telemetry.mjs";

test("parseTelemetryArgs parses defaults and custom flags", () => {
  const def = parseTelemetryArgs([]);
  assert.equal(def.base, "http://127.0.0.1:8811");
  assert.equal(def.iterations, 50);
  assert.equal(def.warmup, 5);
  assert.equal(def.strict, false);
  assert.equal(def.skipLighthouse, false);

  const custom = parseTelemetryArgs([
    "--base=http://127.0.0.1:9999/",
    "--iterations",
    "20",
    "--warmup",
    "2",
    "--strict",
    "--skip-lighthouse",
  ]);
  assert.equal(custom.base, "http://127.0.0.1:9999");
  assert.equal(custom.iterations, 20);
  assert.equal(custom.warmup, 2);
  assert.equal(custom.strict, true);
  assert.equal(custom.skipLighthouse, true);
});

test("computePercentiles computes accurate stats", () => {
  const stats = computePercentiles([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]);
  assert.equal(stats.count, 10);
  assert.equal(stats.min, 10);
  assert.equal(stats.max, 100);
  assert.equal(stats.avg, 55);
  assert.equal(stats.p50, 60);
  assert.equal(stats.p95, 100);
});

test("formatSummaryMarkdown renders 302 P95 and Lighthouse benchmark table", () => {
  const md = formatSummaryMarkdown({
    base: "http://127.0.0.1:8811",
    timestamp: "2026-12-03T08:00:00.000Z",
    redirect302: {
      metrics: { count: 50, avg: 12.5, min: 4.1, p50: 11.2, p95: 25.4, p99: 40.1, max: 45.0 },
    },
    lighthouse: {
      scores: { performance: 95, accessibility: 92, "best-practices": 88, seo: 91 },
      vitals: { fcpMs: 850, lcpMs: 1200, tbtMs: 20, cls: 0.01 },
    },
  });
  assert.match(md, /25\.4 ms/);
  assert.match(md, /PASS/);
  assert.match(md, /best-practices \| 88 \| >= 90 \| BELOW_TARGET/);
  assert.match(md, /Non-blocking telemetry/);
});

test("parseCacheCohorts extracts cfg-src/cap-src from Server-Timing", () => {
  const cohorts = parseCacheCohorts("cfg-src:memo;dur=0, cap-src:cache;dur=1, cfg-src:memo;dur=0, cap-src:d1;dur=3");
  assert.deepEqual(cohorts.cfg, ["memo", "memo"]);
  assert.deepEqual(cohorts.cap, ["cache", "d1"]);
  assert.deepEqual(parseCacheCohorts(""), { cfg: [], cap: [] });
});

test("cacheHitRecap computes cohort hit rates and d1 fallback ratio", () => {
  const recap = cacheHitRecap({
    cfg: ["memo", "cache", "kv", "d1"],
    cap: ["memo", "cache", "kv"],
  });
  assert.equal(recap.cfg.hitRatePercent, 75);
  assert.equal(recap.cap.hitRatePercent, 100);
  assert.equal(recap.d1FallbackRatio, 0.1429);
  assert.equal(recap.passed, false);
  assert.equal(BENCHMARKS.cacheHitRateMinPercent, 99.5);
});

test("cacheHitRecap marks PASS at/above 99.5% and tolerates empty cohorts", () => {
  const good = cacheHitRecap({ cfg: ["memo", "cache", "kv"], cap: ["memo", "cache", "kv"] });
  assert.equal(good.passed, true);
  const empty = cacheHitRecap({ cfg: [], cap: [] });
  assert.equal(empty.passed, false);
  assert.equal(empty.cfg.hitRatePercent, null);
});

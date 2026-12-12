#!/usr/bin/env node
// ops/scripts/ci/perf-quota-probe.mjs
// Minimal scriptable verification probe for click-path performance, cache hit rate,
// and Cloudflare Workers billable request consumption (0 external deps, pure ESM Node 24).
//
// Verifies the 3 hard click-path baselines in a single command:
//   1) Client first-hop 302 P95 < 150ms (configurable --p95-ms, challenge target 120ms)
//   2) Hot-path cache hit rate > 98% (configurable --cache-hit-pct)
//   3) Non-admin Cloudflare Workers billable requests <= 2 req/click (configurable --max-req-per-click)

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const DEFAULT_THRESHOLDS = Object.freeze({
  redirect302P95Ms: 150,
  challengeP95Ms: 120,
  cacheHitRateMinPercent: 98,
  maxReqPerClick: 2,
});

const DO_RPC_SPANS = new Set(["unique-batch", "unique-single", "global-unique", "do-visitor-binding", "click-context"]);

const UNIQUENESS_DO_SPANS = new Set(["unique-batch", "unique-single", "global-unique"]);

const COOKIE_DEDUP_SOURCES = new Set(["cookie", "trk-vh", "cookie-only"]);

const PROBE_COOKIES = ["__trk_vh", "uc"];

/**
 * Parse a click response `Server-Timing` header into structured telemetry and a
 * deterministic Cloudflare Workers billable request estimate.
 *
 * Workers billable request estimation formula (non-admin direct click path):
 *   - Base edge Worker fetch: 1 req/click
 *   - Observed DO RPC spans: +1 each for `unique-batch`, `unique-single`, `global-unique`,
 *     `do-visitor-binding`, `click-context`
 *   - Cookie dedup guard: when `unique-src` is `cookie` | `trk-vh` | `cookie-only`,
 *     uniqueness DO calls (`unique-batch`, `unique-single`, `global-unique`) are 0
 *   - Async attribution DO fallback: when `state-tier:exact` is declared and no
 *     `click-context` span was synchronously observed, no extra sync span is double-counted,
 *     while `asyncAttributionDoEstimate` records +1 if `stateTier === "exact"` and `doCalls === 0`
 *     so callers can inspect the exact-tier async budget separately; `estimatedWorkersReqs`
 *     equals `1 + doCalls + asyncAttributionDoEstimate` (see breakdown fields).
 *
 * Cache hit rule (for steady-state sample):
 *   `cfgSrc !== null && cfgSrc !== "d1" && (capSrc === null || capSrc !== "d1")`
 */
export function parseClickServerTiming(header) {
  const result = {
    cfgSrc: null,
    capSrc: null,
    uniqueSrc: null,
    stateTier: null,
    workerDurMs: null,
    doCalls: 0,
    d1Calls: 0,
    kvFallbackCalls: 0,
    estimatedWorkersReqs: 1,
    spans: [],
  };

  if (typeof header !== "string" || header.trim() === "") {
    return result;
  }

  const entries = header
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);

  let rawDoCalls = 0;
  let uniquenessDoCalls = 0;
  let sawD1LiveConfig = false;
  let sawDbDescQueries = 0;

  for (const entry of entries) {
    const segments = entry
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean);
    if (segments.length === 0) continue;

    const name = segments[0];
    result.spans.push(name);

    let dur = null;
    let desc = null;
    for (let i = 1; i < segments.length; i += 1) {
      const param = segments[i];
      if (param.startsWith("dur=")) {
        const parsed = Number(param.slice(4));
        if (Number.isFinite(parsed)) dur = parsed;
      } else if (param.startsWith("desc=")) {
        desc = param.slice(5).replace(/^"|"$/g, "");
      }
    }

    if (name === "worker" && dur !== null) {
      result.workerDurMs = dur;
    } else if (name.startsWith("cfg-src:")) {
      result.cfgSrc = name.slice("cfg-src:".length) || null;
    } else if (name.startsWith("cap-src:")) {
      result.capSrc = name.slice("cap-src:".length) || null;
    } else if (name.startsWith("unique-src:")) {
      result.uniqueSrc = name.slice("unique-src:".length) || null;
    } else if (name.startsWith("state-tier:")) {
      result.stateTier = name.slice("state-tier:".length) || null;
    } else if (name === "d1-live-config") {
      sawD1LiveConfig = true;
    } else if (name === "db" && desc) {
      const match = /\bq=(\d+)/.exec(desc);
      if (match) sawDbDescQueries += Number(match[1]);
    }

    if (DO_RPC_SPANS.has(name)) {
      rawDoCalls += 1;
      if (UNIQUENESS_DO_SPANS.has(name)) {
        uniquenessDoCalls += 1;
      }
    }
  }

  const cookieDedupActive = result.uniqueSrc !== null && COOKIE_DEDUP_SOURCES.has(result.uniqueSrc);
  const effectiveDoCalls = cookieDedupActive ? Math.max(0, rawDoCalls - uniquenessDoCalls) : rawDoCalls;

  let d1Calls = 0;
  if (result.cfgSrc === "d1") d1Calls += 1;
  if (result.capSrc === "d1") d1Calls += 1;
  if (sawD1LiveConfig && result.cfgSrc !== "d1") d1Calls += 1;
  if (sawDbDescQueries > d1Calls) d1Calls = sawDbDescQueries;

  let kvFallbackCalls = 0;
  if (result.cfgSrc === "kv") kvFallbackCalls += 1;
  if (result.capSrc === "kv") kvFallbackCalls += 1;

  // Exact tier without an explicit synchronous click-context span still schedules
  // an async DO write under waitUntil unless stateTier is edge/tracked or cookie-only.
  const hasExplicitClickContext = result.spans.includes("click-context");
  const exactAsyncDoOverhead =
    result.stateTier === "exact" && !hasExplicitClickContext && !cookieDedupActive && effectiveDoCalls === 0 ? 1 : 0;

  result.doCalls = effectiveDoCalls;
  result.d1Calls = d1Calls;
  result.kvFallbackCalls = kvFallbackCalls;
  result.estimatedWorkersReqs = 1 + effectiveDoCalls + exactAsyncDoOverhead;

  return result;
}

export function isCacheHit(timing) {
  if (!timing || timing.cfgSrc === null) return false;
  if (timing.cfgSrc === "d1") return false;
  if (timing.capSrc !== null && timing.capSrc === "d1") return false;
  return true;
}

export function computePercentiles(values) {
  const nums = Array.isArray(values) ? values.filter((v) => typeof v === "number" && Number.isFinite(v)) : [];
  if (nums.length === 0) {
    return { count: 0, avg: null, min: null, p50: null, p95: null, p99: null, max: null };
  }
  const sorted = [...nums].sort((a, b) => a - b);
  const pick = (q) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * q))];
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    avg: Number((sum / sorted.length).toFixed(2)),
    min: Number(sorted[0].toFixed(2)),
    p50: Number(pick(0.5).toFixed(2)),
    p95: Number(pick(0.95).toFixed(2)),
    p99: Number(pick(0.99).toFixed(2)),
    max: Number(sorted[sorted.length - 1].toFixed(2)),
  };
}

function summarizeCohort(samples) {
  const durations = samples.map((s) => s.durationMs);
  const workerDurs = samples.map((s) => s.timing?.workerDurMs).filter((v) => typeof v === "number");
  const workerReqs = samples.map((s) => s.timing?.estimatedWorkersReqs ?? 1);
  const doCallsList = samples.map((s) => s.timing?.doCalls ?? 0);
  const d1CallsList = samples.map((s) => s.timing?.d1Calls ?? 0);
  const kvCallsList = samples.map((s) => s.timing?.kvFallbackCalls ?? 0);

  const cfgBySrc = {};
  const capBySrc = {};
  const uniqueBySrc = {};
  let cacheEligible = 0;
  let cacheHits = 0;
  let status302Count = 0;

  for (const s of samples) {
    if (s.status === 302) status302Count += 1;
    const t = s.timing;
    if (!t) continue;
    if (t.cfgSrc) cfgBySrc[t.cfgSrc] = (cfgBySrc[t.cfgSrc] || 0) + 1;
    if (t.capSrc) capBySrc[t.capSrc] = (capBySrc[t.capSrc] || 0) + 1;
    if (t.uniqueSrc) uniqueBySrc[t.uniqueSrc] = (uniqueBySrc[t.uniqueSrc] || 0) + 1;
    if (t.cfgSrc !== null) {
      cacheEligible += 1;
      if (isCacheHit(t)) cacheHits += 1;
    }
  }

  const reqStats = computePercentiles(workerReqs);
  const avgDoCalls =
    doCallsList.length > 0 ? Number((doCallsList.reduce((a, b) => a + b, 0) / doCallsList.length).toFixed(2)) : null;
  const totalD1Calls = d1CallsList.reduce((a, b) => a + b, 0);
  const totalKvCalls = kvCallsList.reduce((a, b) => a + b, 0);

  return {
    samples: samples.length,
    status302Count,
    latencyMs: computePercentiles(durations),
    workerDurMs: computePercentiles(workerDurs),
    cache: {
      eligible: cacheEligible,
      hits: cacheHits,
      hitRatePercent: cacheEligible > 0 ? Number(((cacheHits / cacheEligible) * 100).toFixed(2)) : null,
      cfgBySrc,
      capBySrc,
    },
    workersQuota: {
      avgReqPerClick: reqStats.avg,
      p95ReqPerClick: reqStats.p95,
      maxReqPerClick: reqStats.max,
      avgDoCalls,
      totalD1Calls,
      totalKvCalls,
      uniqueBySrc,
    },
  };
}

function normalizeSample(raw) {
  const timing =
    raw.timing && typeof raw.timing === "object" ? raw.timing : parseClickServerTiming(raw.serverTiming || "");
  return {
    cohort: raw.cohort || "warmFresh",
    durationMs: typeof raw.durationMs === "number" ? raw.durationMs : 0,
    status: typeof raw.status === "number" ? raw.status : 302,
    sentCookie: Boolean(raw.sentCookie),
    receivedCookies: Array.isArray(raw.receivedCookies) ? raw.receivedCookies : [],
    timing,
  };
}

/**
 * Evaluate raw probe samples across Cold / Warm-Fresh / Warm-Returning cohorts
 * against the 3 click-path gates (P95 latency, hot-path cache hit rate, Workers req/click).
 *
 * Steady-state gate evaluation uses warm samples (warmFresh + warmReturning) when present,
 * falling back to all samples if only cold samples were supplied. Cold samples are always
 * reported separately so cold-start D1 misses never mask steady-state tail latency or vice versa.
 */
export function evaluateProbeCohorts(samples, thresholds = {}) {
  const effectiveThresholds = {
    redirect302P95Ms: thresholds.redirect302P95Ms ?? DEFAULT_THRESHOLDS.redirect302P95Ms,
    challengeP95Ms: thresholds.challengeP95Ms ?? DEFAULT_THRESHOLDS.challengeP95Ms,
    cacheHitRateMinPercent: thresholds.cacheHitRateMinPercent ?? DEFAULT_THRESHOLDS.cacheHitRateMinPercent,
    maxReqPerClick: thresholds.maxReqPerClick ?? DEFAULT_THRESHOLDS.maxReqPerClick,
  };

  const normalized = (Array.isArray(samples) ? samples : []).map(normalizeSample);
  const coldSamples = normalized.filter((s) => s.cohort === "cold");
  const warmFreshSamples = normalized.filter((s) => s.cohort === "warmFresh");
  const warmReturningSamples = normalized.filter((s) => s.cohort === "warmReturning");
  const warmSamples = [...warmFreshSamples, ...warmReturningSamples];

  const cohorts = {
    cold: summarizeCohort(coldSamples),
    warmFresh: summarizeCohort(warmFreshSamples),
    warmReturning: summarizeCohort(warmReturningSamples),
    warm: summarizeCohort(warmSamples),
    overall: summarizeCohort(normalized),
  };

  const gateSummary = warmSamples.length > 0 ? cohorts.warm : cohorts.overall;
  const p95Ms = gateSummary.latencyMs.p95;
  const cacheHitRatePercent = gateSummary.cache.hitRatePercent;
  const avgReqPerClick = gateSummary.workersQuota.avgReqPerClick;
  const p95ReqPerClick = gateSummary.workersQuota.p95ReqPerClick;

  const reasons = [];

  const p95Passed = gateSummary.samples > 0 && p95Ms !== null && p95Ms < effectiveThresholds.redirect302P95Ms;
  if (!p95Passed) {
    reasons.push(
      p95Ms === null
        ? "302 P95 unavailable (0 steady-state samples)"
        : `302 P95 ${p95Ms}ms >= ${effectiveThresholds.redirect302P95Ms}ms`,
    );
  }

  const cachePassed =
    gateSummary.cache.eligible > 0 &&
    cacheHitRatePercent !== null &&
    cacheHitRatePercent > effectiveThresholds.cacheHitRateMinPercent;
  if (!cachePassed) {
    reasons.push(
      cacheHitRatePercent === null
        ? "Cache hit rate unavailable (no cfg-src Server-Timing observed)"
        : `Cache hit rate ${cacheHitRatePercent}% <= ${effectiveThresholds.cacheHitRateMinPercent}%`,
    );
  }

  const quotaPassed =
    gateSummary.samples > 0 && avgReqPerClick !== null && avgReqPerClick <= effectiveThresholds.maxReqPerClick;
  if (!quotaPassed) {
    reasons.push(
      avgReqPerClick === null
        ? "Workers req/click unavailable (0 steady-state samples)"
        : `Workers req/click avg ${avgReqPerClick} > ${effectiveThresholds.maxReqPerClick}`,
    );
  }

  const challengeP95Passed = gateSummary.samples > 0 && p95Ms !== null && p95Ms < effectiveThresholds.challengeP95Ms;

  const allPassed = p95Passed && cachePassed && quotaPassed;

  return {
    thresholds: effectiveThresholds,
    cohorts,
    summary: {
      scope: warmSamples.length > 0 ? "warm" : "overall",
      samples: gateSummary.samples,
      latencyMs: gateSummary.latencyMs,
      workerDurMs: gateSummary.workerDurMs,
      cacheHitRatePercent,
      avgReqPerClick,
      p95ReqPerClick,
      challengeP95Passed,
    },
    verdict: {
      p95Passed,
      cachePassed,
      quotaPassed,
      allPassed,
      reasons,
    },
  };
}

function fmtMs(val) {
  return val === null || val === undefined ? "N/A" : `${val} ms`;
}

function fmtPct(val) {
  return val === null || val === undefined ? "N/A" : `${val}%`;
}

function fmtNum(val) {
  return val === null || val === undefined ? "N/A" : String(val);
}

/**
 * Render a concise Chinese/English Markdown report showing Cold / Warm-Fresh / Warm-Returning
 * cohorts, P50/P95/P99 latency, Cache bySrc breakdown, Workers req/click breakdown, and gate PASS/FAIL.
 */
export function formatProbeMarkdown(report) {
  const evaluation = report.evaluation || report;
  const { thresholds, cohorts, summary, verdict } = evaluation;
  const statusLabel = verdict.allPassed ? "PASS" : "FAIL";

  const lines = [`## Click-Path Perf & Workers Quota Probe (${statusLabel})`, ""];

  if (report.url) lines.push(`- **Target URL**: \`${report.url}\``);
  if (report.timestamp) lines.push(`- **Timestamp**: \`${report.timestamp}\``);
  if (report.cookieReplayed !== undefined) {
    lines.push(
      `- **Warm-Returning Cookie**: ${report.cookieReplayed ? `\`${report.cookieNames.join(", ")}\` replayed` : "none captured from warmup Set-Cookie"}`,
    );
  }
  lines.push(
    `- **Gate Scope**: \`${summary.scope}\` (n=${summary.samples}) · **Challenge Target**: P95 < ${thresholds.challengeP95Ms} ms (${summary.challengeP95Passed ? "HIT" : "MISS"})`,
    "",
    "### 1. Gate Verdicts / 门禁判定",
    "",
    "| Gate / 指标 | Observed / 实测 | Threshold / 阈值 | Verdict |",
    "|---|---:|---:|---|",
    `| 302 First-Hop P95 (首跳延迟) | ${fmtMs(summary.latencyMs?.p95)} | < ${thresholds.redirect302P95Ms} ms | ${verdict.p95Passed ? "PASS" : "FAIL"} |`,
    `| Hot-Path Cache Hit Rate (缓存命中率) | ${fmtPct(summary.cacheHitRatePercent)} | > ${thresholds.cacheHitRateMinPercent}% | ${verdict.cachePassed ? "PASS" : "FAIL"} |`,
    `| Workers Billable Req/Click (额度消耗) | avg ${fmtNum(summary.avgReqPerClick)} / P95 ${fmtNum(summary.p95ReqPerClick)} | <= ${thresholds.maxReqPerClick} req/click | ${verdict.quotaPassed ? "PASS" : "FAIL"} |`,
    "",
    "### 2. Cohort Latency & Quota / 冷热分层（Cold / Warm-Fresh / Warm-Returning）",
    "",
    "| Cohort / 分组 | n | 302s | P50 | P95 | P99 | Worker P95 | Cache Hit | Avg Req/Click | Avg DO |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  );

  const cohortRows = [
    ["Cold (冷启动/预热)", cohorts.cold],
    ["Warm-Fresh (无 Cookie 新访客)", cohorts.warmFresh],
    ["Warm-Returning (带 Cookie 回访)", cohorts.warmReturning],
    ["Overall (全量)", cohorts.overall],
  ];

  for (const [label, c] of cohortRows) {
    if (!c) continue;
    lines.push(
      `| ${label} | ${c.samples} | ${c.status302Count} | ${fmtMs(c.latencyMs?.p50)} | ${fmtMs(c.latencyMs?.p95)} | ${fmtMs(c.latencyMs?.p99)} | ${fmtMs(c.workerDurMs?.p95)} | ${fmtPct(c.cache?.hitRatePercent)} | ${fmtNum(c.workersQuota?.avgReqPerClick)} | ${fmtNum(c.workersQuota?.avgDoCalls)} |`,
    );
  }

  lines.push(
    "",
    "### 3. Cache `bySrc` & Workers Req/Click Breakdown / 缓存来源与账单拆解",
    "",
    "| Cohort / 分组 | `cfg-src` bySrc | `cap-src` bySrc | `unique-src` bySrc | D1 Calls | KV Calls |",
    "|---|---|---|---|---:|---:|",
  );

  for (const [label, c] of cohortRows) {
    if (!c) continue;
    lines.push(
      `| ${label} | \`${JSON.stringify(c.cache?.cfgBySrc || {})}\` | \`${JSON.stringify(c.cache?.capBySrc || {})}\` | \`${JSON.stringify(c.workersQuota?.uniqueBySrc || {})}\` | ${c.workersQuota?.totalD1Calls ?? 0} | ${c.workersQuota?.totalKvCalls ?? 0} |`,
    );
  }

  if (verdict.reasons.length > 0) {
    lines.push("", "### Failure Reasons / 未达标原因", "");
    for (const reason of verdict.reasons) {
      lines.push(`- ${reason}`);
    }
  }

  lines.push(
    "",
    "> Formula: `estimatedWorkersReqs = 1 (Edge Worker) + doCalls (unique-batch|unique-single|global-unique|do-visitor-binding|click-context; 0 uniqueness DO when unique-src is cookie|trk-vh|cookie-only)`.",
  );

  return `${lines.join("\n")}\n`;
}

export function parseProbeArgs(argv) {
  let url = "";
  let iterations = 50;
  let warmup = 5;
  let p95Ms = DEFAULT_THRESHOLDS.redirect302P95Ms;
  let cacheHitPct = DEFAULT_THRESHOLDS.cacheHitRateMinPercent;
  let maxReqPerClick = DEFAULT_THRESHOLDS.maxReqPerClick;
  let out = "";
  let strict = false;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--help" || a === "-h") help = true;
    else if (a === "--url" && argv[i + 1]) url = argv[++i];
    else if (a.startsWith("--url=")) url = a.slice("--url=".length);
    else if (a === "--iterations" && argv[i + 1]) iterations = Number(argv[++i]);
    else if (a.startsWith("--iterations=")) iterations = Number(a.slice("--iterations=".length));
    else if (a === "--warmup" && argv[i + 1]) warmup = Number(argv[++i]);
    else if (a.startsWith("--warmup=")) warmup = Number(a.slice("--warmup=".length));
    else if (a === "--p95-ms" && argv[i + 1]) p95Ms = Number(argv[++i]);
    else if (a.startsWith("--p95-ms=")) p95Ms = Number(a.slice("--p95-ms=".length));
    else if (a === "--cache-hit-pct" && argv[i + 1]) cacheHitPct = Number(argv[++i]);
    else if (a.startsWith("--cache-hit-pct=")) cacheHitPct = Number(a.slice("--cache-hit-pct=".length));
    else if (a === "--max-req-per-click" && argv[i + 1]) maxReqPerClick = Number(argv[++i]);
    else if (a.startsWith("--max-req-per-click=")) maxReqPerClick = Number(a.slice("--max-req-per-click=".length));
    else if (a === "--out" && argv[i + 1]) out = argv[++i];
    else if (a.startsWith("--out=")) out = a.slice("--out=".length);
    else if (a === "--strict") strict = true;
  }

  return {
    url,
    iterations: Number.isFinite(iterations) && iterations > 0 ? Math.floor(iterations) : 50,
    warmup: Number.isFinite(warmup) && warmup >= 0 ? Math.floor(warmup) : 5,
    p95Ms: Number.isFinite(p95Ms) && p95Ms > 0 ? p95Ms : DEFAULT_THRESHOLDS.redirect302P95Ms,
    cacheHitPct:
      Number.isFinite(cacheHitPct) && cacheHitPct >= 0 && cacheHitPct <= 100
        ? cacheHitPct
        : DEFAULT_THRESHOLDS.cacheHitRateMinPercent,
    maxReqPerClick:
      Number.isFinite(maxReqPerClick) && maxReqPerClick >= 1 ? maxReqPerClick : DEFAULT_THRESHOLDS.maxReqPerClick,
    out: out ? resolve(out) : "",
    strict,
    help,
  };
}

export function extractReplayCookies(headers) {
  const rawSetCookies =
    typeof headers?.getSetCookie === "function"
      ? headers.getSetCookie()
      : headers?.get?.("set-cookie")
        ? [headers.get("set-cookie")]
        : [];

  const jar = new Map();
  for (const headerLine of rawSetCookies) {
    if (typeof headerLine !== "string") continue;
    const firstPair = headerLine.split(";")[0]?.trim() || "";
    const eqIdx = firstPair.indexOf("=");
    if (eqIdx <= 0) continue;
    const name = firstPair.slice(0, eqIdx).trim();
    const value = firstPair.slice(eqIdx + 1).trim();
    if (PROBE_COOKIES.includes(name) && value) {
      jar.set(name, value);
    }
  }
  return jar;
}

function formatCookieHeader(jar) {
  return [...jar.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

async function probeOnce(url, { cohort, cookieHeader = "", timeoutMs = 5000 } = {}) {
  const headers = {};
  if (cookieHeader) headers.cookie = cookieHeader;

  const t0 = performance.now();
  const res = await fetch(url, {
    redirect: "manual",
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  await res.arrayBuffer().catch(() => {});
  const durationMs = Number((performance.now() - t0).toFixed(2));

  const serverTiming = res.headers.get("server-timing") || "";
  const location = res.headers.get("location") || null;
  const captured = extractReplayCookies(res.headers);

  return {
    cohort,
    status: res.status,
    location,
    durationMs,
    sentCookie: Boolean(cookieHeader),
    receivedCookies: [...captured.keys()],
    capturedJar: captured,
    serverTiming,
    timing: parseClickServerTiming(serverTiming),
  };
}

export async function runLiveProbe(opts) {
  if (!opts.url) {
    throw new Error("Missing required --url <clickUrl>");
  }

  const samples = [];
  const replayJar = new Map();

  for (let i = 0; i < opts.warmup; i += 1) {
    const sample = await probeOnce(opts.url, { cohort: "cold" });
    if (sample.status === 302 && replayJar.size === 0 && sample.capturedJar.size > 0) {
      for (const [k, v] of sample.capturedJar.entries()) replayJar.set(k, v);
    }
    const { capturedJar: _jar, ...serializable } = sample;
    samples.push(serializable);
  }

  const freshCount = Math.floor(opts.iterations / 2);
  const returningCount = opts.iterations - freshCount;

  for (let i = 0; i < freshCount; i += 1) {
    const sample = await probeOnce(opts.url, { cohort: "warmFresh" });
    if (sample.status === 302 && replayJar.size === 0 && sample.capturedJar.size > 0) {
      for (const [k, v] of sample.capturedJar.entries()) replayJar.set(k, v);
    }
    const { capturedJar: _jar, ...serializable } = sample;
    samples.push(serializable);
  }

  const replayCookieHeader = formatCookieHeader(replayJar);
  for (let i = 0; i < returningCount; i += 1) {
    const sample = await probeOnce(opts.url, {
      cohort: "warmReturning",
      cookieHeader: replayCookieHeader,
    });
    const { capturedJar: _jar, ...serializable } = sample;
    samples.push(serializable);
  }

  const evaluation = evaluateProbeCohorts(samples, {
    redirect302P95Ms: opts.p95Ms,
    challengeP95Ms: DEFAULT_THRESHOLDS.challengeP95Ms,
    cacheHitRateMinPercent: opts.cacheHitPct,
    maxReqPerClick: opts.maxReqPerClick,
  });

  return {
    url: opts.url,
    timestamp: new Date().toISOString(),
    config: {
      warmup: opts.warmup,
      iterations: opts.iterations,
      warmFreshCount: freshCount,
      warmReturningCount: returningCount,
      strict: opts.strict,
    },
    cookieReplayed: replayJar.size > 0,
    cookieNames: [...replayJar.keys()],
    evaluation,
    samples,
  };
}

function printHelp() {
  console.log(`Usage: node ops/scripts/ci/perf-quota-probe.mjs --url <clickUrl> [options]

Verify 3 click-path baselines in one command (uses redirect: "manual"):
  1) 302 first-hop P95 < --p95-ms (default: 150, challenge: 120)
  2) Hot-path cache hit rate > --cache-hit-pct (default: 98)
  3) Workers billable req/click <= --max-req-per-click (default: 2)

Options:
  --url <clickUrl>          Target click URL to probe (required)
  --iterations <N>          Steady-state iterations split into Warm-Fresh / Warm-Returning (default: 50)
  --warmup <N>              Cold/warmup iterations before steady-state (default: 5)
  --p95-ms <ms>             302 first-hop P95 latency threshold in ms (default: 150)
  --cache-hit-pct <pct>     Minimum hot-path cache hit rate percentage (default: 98)
  --max-req-per-click <N>   Maximum estimated Workers billable requests per click (default: 2)
  --out <file>              Write full JSON report to file
  --strict                  Exit with code 1 when any gate fails
  --help, -h                Show this help message`);
}

async function main() {
  const opts = parseProbeArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }
  if (!opts.url) {
    printHelp();
    process.exit(1);
  }

  const report = await runLiveProbe(opts);
  if (opts.out) {
    mkdirSync(dirname(opts.out), { recursive: true });
    writeFileSync(opts.out, JSON.stringify(report, null, 2));
  }

  console.log(formatProbeMarkdown(report));

  if (opts.strict && !report.evaluation.verdict.allPassed) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error("[perf-quota-probe] fatal:", err);
    process.exit(1);
  });
}

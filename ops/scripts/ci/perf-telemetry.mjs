#!/usr/bin/env node
// ops/scripts/ci/perf-telemetry.mjs
// 非阻塞性能基准遥测脚本（供 CI perf job 与 AI Agent 分析使用）：
//   1. 测量本地 workerd fixture 302 重定向延迟（目标基准：P95 < 200ms）
//   2. 测量本地 SPA Lighthouse 分数与 Core Web Vitals（目标基准：各项 >= 90）
//   3. 输出结构化 JSON 报告与 GitHub Step Summary Markdown（默认非阻塞 exit 0；传 --strict 时越线 exit 1）

import { randomUUID } from "node:crypto";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export const BENCHMARKS = {
  redirect302P95Ms: 200,
  lighthouseMinScore: 90,
  // #720 缓存命中门禁：#753 最新权威口径为 L0+L1 命中率 >= 99.5%；本脚本以「D1 回源占比」反向
  // 度量缓存命中（cfg-src/cap-src 中非 d1 即命中）。stricter 时该门禁一并生效。
  cacheHitRateMinPercent: 99.5,
};

/** 从 302 响应的 Server-Timing 头解析缓存来源扎堆（cfg-src:<src> / cap-src:<src>）。 */
export function parseCacheCohorts(serverTiming) {
  const out = { cfg: [], cap: [] };
  if (!serverTiming) return out;
  const re = /(cfg-src|cap-src):([a-z0-9]+)/g;
  let m;
  while ((m = re.exec(serverTiming)) !== null) out[m[1] === "cfg-src" ? "cfg" : "cap"].push(m[2]);
  return out;
}

export function cacheHitRecap(cohorts) {
  const recap = {};
  for (const key of ["cfg", "cap"]) {
    const list = cohorts[key] || [];
    const total = list.length;
    const d1 = list.filter((s) => s === "d1").length;
    recap[key] = {
      samples: total,
      bySrc: list.reduce((acc, s) => ((acc[s] = (acc[s] || 0) + 1), acc), {}),
      hitRatePercent: total > 0 ? Number((((total - d1) / total) * 100).toFixed(2)) : null,
    };
  }
  const totalCohortSamples = recap.cfg.samples + recap.cap.samples;
  const d1Samples = (recap.cfg.bySrc.d1 || 0) + (recap.cap.bySrc.d1 || 0);
  recap.d1FallbackRatio = totalCohortSamples > 0 ? Number(Number((d1Samples / totalCohortSamples).toFixed(4))) : null;
  recap.passed =
    recap.cfg.samples > 0 &&
    recap.cap.samples > 0 &&
    recap.cfg.hitRatePercent !== null &&
    recap.cfg.hitRatePercent >= BENCHMARKS.cacheHitRateMinPercent;
  return recap;
}

export function parseTelemetryArgs(argv) {
  let base = "http://127.0.0.1:8811";
  let lhBase = "";
  let out = "perf-telemetry.json";
  let iterations = 50;
  let warmup = 5;
  let strict = false;
  let skipLighthouse = false;

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--base" && argv[i + 1]) base = argv[++i];
    else if (a.startsWith("--base=")) base = a.slice("--base=".length);
    else if (a === "--lh-base" && argv[i + 1]) lhBase = argv[++i];
    else if (a.startsWith("--lh-base=")) lhBase = a.slice("--lh-base=".length);
    else if (a === "--out" && argv[i + 1]) out = argv[++i];
    else if (a.startsWith("--out=")) out = a.slice("--out=".length);
    else if (a === "--iterations" && argv[i + 1]) iterations = Number(argv[++i]);
    else if (a === "--warmup" && argv[i + 1]) warmup = Number(argv[++i]);
    else if (a === "--strict") strict = true;
    else if (a === "--skip-lighthouse") skipLighthouse = true;
  }

  return {
    base: base.replace(/\/+$/, ""),
    lhBase: (lhBase || base).replace(/\/+$/, ""),
    out: resolve(out),
    iterations: Number.isFinite(iterations) && iterations > 0 ? Math.floor(iterations) : 50,
    warmup: Number.isFinite(warmup) && warmup >= 0 ? Math.floor(warmup) : 5,
    strict,
    skipLighthouse,
  };
}

export function computePercentiles(samples) {
  if (!Array.isArray(samples) || samples.length === 0) {
    return { count: 0, avg: null, min: null, p50: null, p95: null, p99: null, max: null };
  }
  const sorted = [...samples].sort((a, b) => a - b);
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

export function formatSummaryMarkdown(report) {
  const r302 = report.redirect302;
  const lh = report.lighthouse;
  const lines = [
    "## Performance Telemetry (Non-Blocking)",
    "",
    `- **Base URL**: \`${report.base}\``,
    `- **Timestamp**: \`${report.timestamp}\``,
    "",
    "### 1. Click 302 Redirect Latency (Benchmark: P95 < 200ms)",
    "",
  ];

  if (r302?.error) {
    lines.push(`- **Status**: ERROR (\`${r302.error}\`)`);
  } else if (r302?.metrics) {
    const m = r302.metrics;
    const pass = m.p95 !== null && m.p95 < BENCHMARKS.redirect302P95Ms;
    lines.push("| Metric | Value | Benchmark | Status |");
    lines.push("|---|---:|---:|---|");
    lines.push(`| P50 | ${m.p50} ms | - | - |`);
    lines.push(
      `| **P95** | **${m.p95} ms** | **< ${BENCHMARKS.redirect302P95Ms} ms** | ${pass ? "PASS" : "BELOW_TARGET"} |`,
    );
    lines.push(`| P99 | ${m.p99} ms | - | - |`);
    lines.push(`| Avg (min/max) | ${m.avg} ms (${m.min}/${m.max}) | - | n=${m.count} |`);
  }

  lines.push("", "### 2. Lighthouse Scores (Benchmark: All >= 90)", "");
  if (lh?.skipped) {
    lines.push("- **Status**: SKIPPED");
  } else if (lh?.error) {
    lines.push(`- **Status**: ERROR (\`${lh.error}\`)`);
  } else if (lh?.scores) {
    lines.push("| Category | Score | Benchmark | Status |");
    lines.push("|---|---:|---:|---|");
    for (const cat of ["performance", "accessibility", "best-practices", "seo"]) {
      const val = lh.scores[cat];
      const ok = typeof val === "number" && val >= BENCHMARKS.lighthouseMinScore;
      lines.push(
        `| ${cat} | ${val ?? "N/A"} | >= ${BENCHMARKS.lighthouseMinScore} | ${ok ? "PASS" : "BELOW_TARGET"} |`,
      );
    }
    if (lh.vitals) {
      lines.push(
        "",
        `- **Core Web Vitals**: FCP=${lh.vitals.fcpMs ?? "N/A"}ms, LCP=${lh.vitals.lcpMs ?? "N/A"}ms, TBT=${lh.vitals.tbtMs ?? "N/A"}ms, CLS=${lh.vitals.cls ?? "N/A"}`,
      );
    }
  }

  lines.push("", "### 3. Cache Hit Rate (Benchmark: cfg/cap >= 99.5%, via Server-Timing cohorts)", "");
  const cache = report.redirect302?.cache;
  if (!cache) {
    lines.push("- **Status**: N/A (no Server-Timing cache cohorts observed)");
  } else {
    const rows = ["| Cohort | Samples | Hit Rate | bySrc |", "|---|---:|---:|---|"];
    for (const key of ["cfg", "cap"]) {
      const c = cache[key];
      const hitMark =
        c.hitRatePercent === null
          ? "-"
          : c.hitRatePercent >= BENCHMARKS.cacheHitRateMinPercent
            ? "PASS"
            : "BELOW_TARGET";
      rows.push(`| ${key} | ${c.samples} | ${c.hitRatePercent ?? "N/A"}% (${hitMark}) | ${JSON.stringify(c.bySrc)} |`);
    }
    lines.push(rows.join("\n"));
    lines.push(`- **D1 fallback ratio**: ${cache.d1FallbackRatio ?? "N/A"} (target < 0.5%)`);
    lines.push(`- **Status**: ${cache.passed ? "PASS" : "BELOW_TARGET"}`);
  }

  lines.push("", "> Note: Non-blocking telemetry for AI Agent optimization tracking.");
  return lines.join("\n") + "\n";
}

async function waitForServer(base, timeoutMs = 60_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${base}/__fixture/identity`, { signal: AbortSignal.timeout(3000) });
      if (r.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Fixture server not ready at ${base} within ${timeoutMs}ms`);
}

async function measure302Redirect(base, warmup, iterations) {
  const loginRes = await fetch(`${base}/api/admin/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "fixture-admin", password: "fixture-only-password" }),
    signal: AbortSignal.timeout(10_000),
  });
  if (!loginRes.ok) throw new Error(`Admin login failed: HTTP ${loginRes.status}`);
  const { token } = await loginRes.json();

  const api = async (path, body) => {
    const r = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    if (!r.ok) throw new Error(`POST ${path} failed: HTTP ${r.status}`);
    return (await r.json()).row;
  };

  const suffix = randomUUID().slice(0, 8);
  const alias = `perf-${suffix}`;
  const source = await api("/api/admin/sources", { name: `Perf source ${suffix}`, type: "manual" });
  const offer = await api("/api/admin/offers", {
    name: `Perf offer ${suffix}`,
    url: `${base}/__fixture/offer`,
    network_id: "9101",
  });
  const campaign = await api("/api/admin/campaigns", {
    name: `Perf campaign ${suffix}`,
    alias,
    default_offer_id: String(offer.id),
    default_source_id: String(source.id),
    state: "active",
  });
  await api("/api/admin/flows", {
    name: `Perf flow ${suffix}`,
    campaign_id: String(campaign.id),
    offer_id: String(offer.id),
    state: "active",
  });

  const clickUrl = `${base}/c/${campaign.id}`;

  // hermetic fixture 里 KV `livecfg:v1:version` 从未被写过（管理端建实体走定向失效，
  // version 为 null 时既不预热也不 bump）→ 每次点击 bypass 到 D1、cfg/cap 命中率恒为 0。
  // 显式播种一次版本 token，使门禁测的是生产等价稳态（生产该键由管理端写路径创建）。
  const seedRes = await fetch(`${base}/__fixture/seed-livecfg-version`, {
    method: "POST",
    signal: AbortSignal.timeout(10_000),
  });
  if (!seedRes.ok) throw new Error(`Seed livecfg version failed: HTTP ${seedRes.status}`);

  const samples = [];
  const cohorts = { cfg: [], cap: [] };
  let status302Count = 0;

  for (let i = 0; i < warmup + iterations; i += 1) {
    const t0 = performance.now();
    const res = await fetch(clickUrl, { redirect: "manual", signal: AbortSignal.timeout(5000) });
    await res.arrayBuffer().catch(() => {});
    const dt = performance.now() - t0;
    if (i >= warmup) {
      samples.push(dt);
      if (res.status === 302) status302Count += 1;
      // #720/#753 缓存命中：只统计稳态（warmup 之后）的 Server-Timing cfg-src/cap-src 扎堆。
      // 冷启动首批必然回源 d1，若计入会系统性压低命中率、误红门禁。
      const picked = parseCacheCohorts(res.headers.get("server-timing") || "");
      cohorts.cfg.push(...picked.cfg);
      cohorts.cap.push(...picked.cap);
    }
  }

  const metrics = computePercentiles(samples);
  const cache = cacheHitRecap(cohorts);
  return {
    url: clickUrl,
    warmup,
    iterations,
    status302Count,
    metrics,
    cache,
    benchmarkMs: BENCHMARKS.redirect302P95Ms,
    passed: status302Count > 0 && metrics.p95 !== null && metrics.p95 < BENCHMARKS.redirect302P95Ms,
  };
}

async function measureLighthouse(base) {
  const { chromium } = await import("@playwright/test");
  const { default: lighthouse } = await import("lighthouse");
  const targetUrl = `${base}/login`;
  const port = 9223;
  const browser = await chromium.launch({
    headless: true,
    args: [`--remote-debugging-port=${port}`, "--no-sandbox", "--disable-gpu"],
  });

  try {
    const { lhr } = await lighthouse(targetUrl, {
      port,
      output: "json",
      logLevel: "error",
      onlyCategories: ["performance", "accessibility", "best-practices", "seo"],
    });
    if (lhr.runtimeError) {
      throw new Error(`${lhr.runtimeError.code}: ${lhr.runtimeError.message}`);
    }
    const scores = {};
    for (const [k, v] of Object.entries(lhr.categories || {})) {
      if (typeof v?.score === "number") scores[k] = Math.round(v.score * 100);
    }
    const audits = lhr.audits || {};
    const vitals = {
      fcpMs: audits["first-contentful-paint"]?.numericValue
        ? Math.round(audits["first-contentful-paint"].numericValue)
        : null,
      lcpMs: audits["largest-contentful-paint"]?.numericValue
        ? Math.round(audits["largest-contentful-paint"].numericValue)
        : null,
      tbtMs: audits["total-blocking-time"]?.numericValue
        ? Math.round(audits["total-blocking-time"].numericValue)
        : null,
      cls:
        typeof audits["cumulative-layout-shift"]?.numericValue === "number"
          ? Number(audits["cumulative-layout-shift"].numericValue.toFixed(4))
          : null,
    };
    const passed = ["performance", "accessibility", "best-practices", "seo"].every(
      (cat) => typeof scores[cat] === "number" && scores[cat] >= BENCHMARKS.lighthouseMinScore,
    );
    return { url: targetUrl, scores, vitals, benchmarkMinScore: BENCHMARKS.lighthouseMinScore, passed };
  } finally {
    await browser.close();
  }
}

async function main() {
  const opts = parseTelemetryArgs(process.argv.slice(2));
  const report = {
    base: opts.base,
    timestamp: new Date().toISOString(),
    benchmarks: BENCHMARKS,
    redirect302: null,
    lighthouse: null,
  };

  await waitForServer(opts.base);

  try {
    report.redirect302 = await measure302Redirect(opts.base, opts.warmup, opts.iterations);
  } catch (err) {
    report.redirect302 = { error: err instanceof Error ? err.message : String(err), passed: false };
  }

  if (opts.skipLighthouse) {
    report.lighthouse = { skipped: true, passed: true };
  } else {
    try {
      report.lighthouse = await measureLighthouse(opts.lhBase);
    } catch (err) {
      report.lighthouse = { error: err instanceof Error ? err.message : String(err), passed: false };
    }
  }

  mkdirSync(dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, JSON.stringify(report, null, 2));

  const md = formatSummaryMarkdown(report);
  console.log(md);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
  }

  const allPassed =
    Boolean(report.redirect302?.passed) &&
    Boolean(report.lighthouse?.passed) &&
    Boolean(report.redirect302?.cache?.passed);
  if (opts.strict && !allPassed) {
    process.exit(1);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error("[perf-telemetry] fatal:", err);
    process.exit(1);
  });
}

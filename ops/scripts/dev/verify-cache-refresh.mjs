#!/usr/bin/env node
/**
 * verify-cache-refresh.mjs — 独立实测脚本：
 * 1) 验证点击热路径（302 重定向 + Server-Timing worker;dur + cfg-src/cap-src）在多轮请求下的命中率（目标 ≥99.5%）与 P95 延迟（目标 ≤100-200ms）。
 * 2) 验证 DB 更新后（Flow 切换 / Offer URL 修改），边缘缓存实际刷新到新目标 URL 的传播延迟（目标 ≤2s）。
 *    - 自动复用固定探测实体 `cache-probe-reusable`（不自动 DELETE 远端测试数据）。
 *
 * 用法：
 *   node ops/scripts/dev/verify-cache-refresh.mjs --base https://p.isuyee.com --iterations 200 --conc 10
 */
import { performance } from "node:perf_hooks";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const idx = args.indexOf(name);
  return idx >= 0 && idx + 1 < args.length ? args[idx + 1] : fallback;
};

const BASE = arg("--base", "https://p.isuyee.com").replace(/\/$/, "");
const ITERATIONS = Number(arg("--iterations", "200"));
const CONC = Number(arg("--conc", "10"));
const POLL_MAX_MS = Number(arg("--poll-max-ms", "10000"));
const POLL_INTERVAL_MS = Number(arg("--poll-interval-ms", "200"));

const USER = process.env.ADMIN_USERNAME;
const PASS = process.env.ADMIN_PASSWORD;

function parseServerTiming(headerValue) {
  const raw = headerValue || "";
  const workerMatch = raw.match(/worker;\s*dur=([\d.]+)/);
  const cfgMatch = raw.match(/cfg-src:(memo|cache|kv|d1)/);
  const capMatch = raw.match(/cap-src:(memo|cache|kv|d1|none)/);
  return {
    raw,
    workerMs: workerMatch ? Number(workerMatch[1]) : null,
    cfgSrc: cfgMatch ? cfgMatch[1] : null,
    capSrc: capMatch ? capMatch[1] : null,
  };
}

async function api(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(15000),
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}

async function hitClick(url) {
  const t0 = performance.now();
  const res = await fetch(url, {
    redirect: "manual",
    headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0" },
    signal: AbortSignal.timeout(15000),
  });
  const e2eMs = performance.now() - t0;
  const st = parseServerTiming(res.headers.get("server-timing"));
  return {
    status: res.status,
    location: res.headers.get("location") || "",
    e2eMs,
    ...st,
  };
}

function pct(sorted, q) {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor((q / 100) * sorted.length))];
}

async function main() {
  if (!USER || !PASS) {
    console.error("[verify-cache] 需要 ADMIN_USERNAME 和 ADMIN_PASSWORD 环境变量");
    process.exit(2);
  }

  const login = await api("/api/admin/auth/login", { method: "POST", body: { username: USER, password: PASS } });
  const token = login.json?.token;
  if (login.status !== 200 || !token) {
    console.error(`[verify-cache] 登录失败: status=${login.status}`);
    process.exit(1);
  }

  const probeTag = "cache-probe-reusable";
  const suffix = Date.now();
  const [offersRes, campsRes] = await Promise.all([
    api("/api/admin/offers?limit=200", { token }),
    api("/api/admin/campaigns?limit=200", { token }),
  ]);
  const existingOffers = offersRes.json?.rows ?? [];
  const existingCamps = campsRes.json?.rows ?? [];

  let offerA = existingOffers.find((o) => o.name === `${probeTag}-offerA`);
  if (!offerA) {
    const oa = await api("/api/admin/offers", {
      method: "POST",
      token,
      body: { name: `${probeTag}-offerA`, url: `https://example.com/${probeTag}-a-${suffix}` },
    });
    offerA = oa.json?.row;
  }
  let offerB = existingOffers.find((o) => o.name === `${probeTag}-offerB`);
  if (!offerB) {
    const ob = await api("/api/admin/offers", {
      method: "POST",
      token,
      body: { name: `${probeTag}-offerB`, url: `https://example.com/${probeTag}-b-${suffix}` },
    });
    offerB = ob.json?.row;
  }
  if (!offerA?.id || !offerB?.id) throw new Error("准备测试 Offer 失败");

  await api(`/api/admin/offers/${offerA.id}`, {
    method: "PUT",
    token,
    body: { name: offerA.name, url: `https://example.com/${probeTag}-a-${suffix}`, status: "active" },
  });
  await api(`/api/admin/offers/${offerB.id}`, {
    method: "PUT",
    token,
    body: { name: offerB.name, url: `https://example.com/${probeTag}-b-${suffix}`, status: "active" },
  });

  let camp = existingCamps.find((c) => c.name === `${probeTag}-camp`);
  if (!camp) {
    const cr = await api("/api/admin/campaigns", {
      method: "POST",
      token,
      body: { name: `${probeTag}-camp`, default_offer_id: String(offerA.id), state: "active" },
    });
    camp = cr.json?.row;
  }
  if (!camp?.id) throw new Error("准备测试 Campaign 失败");

  const flowsRes = await api(`/api/admin/flows?campaign_id=${camp.id}&limit=50`, { token });
  let flow = (flowsRes.json?.rows ?? []).find((f) => f.name === `${probeTag}-flow`);
  if (!flow) {
    const fl = await api("/api/admin/flows", {
      method: "POST",
      token,
      body: {
        name: `${probeTag}-flow`,
        campaign_id: String(camp.id),
        offer_id: String(offerA.id),
        is_default: 1,
        state: "active",
      },
    });
    flow = fl.json?.row;
  } else {
    await api(`/api/admin/flows/${flow.id}`, {
      method: "PUT",
      token,
      body: { offer_id: String(offerA.id), state: "active" },
    });
  }
  if (!flow?.id) throw new Error("准备测试 Flow 失败");

  const clickUrl = `${BASE}/c/${camp.id}`;
  console.log(`[verify-cache] 测试链接: ${clickUrl}`);

  // 等 2s 让基线复位完成，并预热 3 次确保热路径处于稳态缓存
  await new Promise((r) => setTimeout(r, 2000));
  for (let i = 0; i < 3; i++) await hitClick(clickUrl);

  const results = [];
  const workers = Array.from({ length: Math.min(CONC, ITERATIONS) }, () =>
    (async () => {
      while (results.length < ITERATIONS) {
        const r = await hitClick(clickUrl);
        results.push(r);
      }
    })(),
  );
  await Promise.all(workers);

  const workerTimes = results.map((r) => r.workerMs ?? r.e2eMs).sort((a, b) => a - b);
  const e2eTimes = results.map((r) => r.e2eMs).sort((a, b) => a - b);
  const cfgCounts = {};
  const capCounts = {};
  let cfgCacheHits = 0;
  let capCacheHits = 0;
  for (const r of results) {
    cfgCounts[r.cfgSrc ?? "unknown"] = (cfgCounts[r.cfgSrc ?? "unknown"] ?? 0) + 1;
    capCounts[r.capSrc ?? "unknown"] = (capCounts[r.capSrc ?? "unknown"] ?? 0) + 1;
    if (r.cfgSrc && r.cfgSrc !== "d1") cfgCacheHits += 1;
    if (r.capSrc && r.capSrc !== "d1" && r.capSrc !== "none") capCacheHits += 1;
  }

  const cfgHitRate = (cfgCacheHits / results.length) * 100;
  const capHitRate = (capCacheHits / results.length) * 100;

  console.log("\n=== 1. 热路径压测结果 ===");
  console.log(
    `  样本数: ${results.length}, 状态 302 比例: ${results.filter((r) => r.status === 302).length}/${results.length}`,
  );
  console.log(
    `  Worker 耗时 (Server-Timing): P50=${pct(workerTimes, 50).toFixed(1)}ms | P95=${pct(workerTimes, 95).toFixed(1)}ms | P99=${pct(workerTimes, 99).toFixed(1)}ms | Max=${workerTimes.at(-1)?.toFixed(1)}ms`,
  );
  console.log(
    `  端到端 RTT (含本机网络):      P50=${pct(e2eTimes, 50).toFixed(1)}ms | P95=${pct(e2eTimes, 95).toFixed(1)}ms`,
  );
  console.log(`  LiveConfig 缓存命中率: ${cfgHitRate.toFixed(2)}% (分布: ${JSON.stringify(cfgCounts)})`);
  console.log(`  Capacity   缓存命中率: ${capHitRate.toFixed(2)}% (分布: ${JSON.stringify(capCounts)})`);

  // 场景 A: 修改 Flow 指向 Offer B
  const tStartA = performance.now();
  await api(`/api/admin/flows/${flow.id}`, {
    method: "PUT",
    token,
    body: { offer_id: String(offerB.id) },
  });
  const tApiDoneA = performance.now();
  let afterApiMsA = null;
  while (performance.now() - tApiDoneA <= POLL_MAX_MS) {
    const probe = await hitClick(clickUrl);
    if (probe.location.includes(`${probeTag}-b-${suffix}`)) {
      afterApiMsA = performance.now() - tApiDoneA;
      break;
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }

  // 场景 B: 修改 Offer B 自身 URL
  const tStartB = performance.now();
  const putB = await api(`/api/admin/offers/${offerB.id}`, {
    method: "PUT",
    token,
    body: { name: offerB.name, url: `https://example.com/${probeTag}-b-v2-${suffix}` },
  });
  if (putB.status !== 200) throw new Error(`Offer B PUT failed: ${putB.status} ${JSON.stringify(putB.json)}`);
  const tApiDoneB = performance.now();
  let afterApiMsB = null;
  while (performance.now() - tApiDoneB <= POLL_MAX_MS) {
    const probe = await hitClick(clickUrl);
    if (probe.location.includes(`${probeTag}-b-v2-${suffix}`)) {
      afterApiMsB = performance.now() - tApiDoneB;
      break;
    }
    await new Promise((r) => setTimeout(r, POLL_INTERVAL_MS));
  }

  console.log("\n=== 2. DB 更新 → 边缘缓存刷新延迟 ===");
  console.log(
    `  场景 A (修改 Flow 指向新 Offer): API耗时=${(tApiDoneA - tStartA).toFixed(0)}ms, API完成后缓存生效=${afterApiMsA !== null ? `${afterApiMsA.toFixed(0)}ms` : `>${POLL_MAX_MS}ms TIMEOUT`}`,
  );
  console.log(
    `  场景 B (修改 Offer 自身 URL):   API耗时=${(tApiDoneB - tStartB).toFixed(0)}ms, API完成后缓存生效=${afterApiMsB !== null ? `${afterApiMsB.toFixed(0)}ms` : `>${POLL_MAX_MS}ms TIMEOUT`}`,
  );

  const pass =
    cfgHitRate >= 99.5 &&
    capHitRate >= 99.5 &&
    pct(workerTimes, 95) <= 200 &&
    afterApiMsA !== null &&
    afterApiMsA <= 2000 &&
    afterApiMsB !== null &&
    afterApiMsB <= 2000;
  console.log(`\n[verify-cache] 总结论: ${pass ? "PASS" : "NEEDS_ATTENTION"}`);
  process.exitCode = pass ? 0 : 1;
}

main().catch((err) => {
  console.error("[verify-cache] fatal:", err);
  process.exit(1);
});

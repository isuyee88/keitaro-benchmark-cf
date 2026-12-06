#!/usr/bin/env node
/**
 * verify-capacity-propagation.mjs —— 实测「转化写 D1 后，容量判定多久在边缘生效」。
 *
 * 为什么存在（用户 2026-12-07 提问）：如果 DB 更新 → 边缘缓存生效能稳定 ≤10s，
 * 就可以不为容量单独设 TTL（沿用统一 60 分钟）。本脚本给出**可复跑的实测数字**：
 *
 *   阶段 1 预热：连续点击，确认 302 → offerA，记录 cap-src / colo（cf-ray）。
 *   阶段 2 触顶：发 1 笔真实 postback 转化（写 D1 计数器 + write-through 缓存），
 *               随后每 200ms 轮询点击，记录「仍放行 offerA」的占比随时间变化。
 *   阶段 3 恢复：管理端把 total_cap 调高（走 offer epoch bump），测恢复放行耗时。
 *
 * 判定信号：offerA 设了 alternative_offer_id=offerB；触顶后点击应 302 → offerB 的 URL
 * （若替代链也耗尽则 404）。用 URL 变化做信号，避免把网络抖动误判成生效。
 *
 * 约束：
 *   - 只新增/更新**专用探针实体**（cap-probe-reusable-*），不改动任何真实投放数据；不删除数据。
 *   - 凭据从环境变量读取（ADMIN_USERNAME / ADMIN_PASSWORD / POSTBACK_KEY），不落盘、不打印。
 *   - 需要 `x-postback-key`（全局 POSTBACK_KEY）与真实 click_id（从点击响应的 subid / ct cookie 取）。
 *
 * 用法：
 *   ADMIN_USERNAME=... ADMIN_PASSWORD=... POSTBACK_KEY=... \
 *     node ops/scripts/dev/verify-capacity-propagation.mjs \
 *       [--base https://p.isuyee.com] [--poll-max-ms 180000] [--poll-interval-ms 200] [--json out.json]
 */

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
};

const BASE = arg("--base", "https://p.isuyee.com").replace(/\/$/, "");
const POLL_MAX_MS = Number(arg("--poll-max-ms", "180000"));
const POLL_INTERVAL_MS = Number(arg("--poll-interval-ms", "200"));
const JSON_OUT = arg("--json");
const TAG = "cap-probe-reusable";
const USER = process.env.ADMIN_USERNAME;
const PASS = process.env.ADMIN_PASSWORD;
const POSTBACK_KEY = process.env.POSTBACK_KEY;

if (!USER || !PASS || !POSTBACK_KEY) {
  console.error("[cap-probe] 需要 ADMIN_USERNAME / ADMIN_PASSWORD / POSTBACK_KEY");
  process.exit(2);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(path, { method = "GET", token, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const json = await res.json().catch(() => null);
  return { status: res.status, json };
}

function parseServerTiming(headerValue) {
  const raw = headerValue || "";
  return {
    workerMs: Number(raw.match(/worker;\s*dur=([\d.]+)/)?.[1] ?? NaN),
    capSrc: raw.match(/cap-src:(memo|cache|kv|d1|none)/)?.[1] ?? null,
    cfgSrc: raw.match(/cfg-src:(memo|cache|kv|d1)/)?.[1] ?? null,
  };
}

function coloOf(ray) {
  const m = /-([A-Z]{3})$/.exec(ray || "");
  return m ? m[1] : ray || "unknown";
}

async function hitClick(url) {
  const res = await fetch(url, {
    redirect: "manual",
    headers: { "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0" },
    signal: AbortSignal.timeout(20000),
  });
  const location = res.headers.get("location") || "";
  const setCookie = res.headers.get("set-cookie") || "";
  const subid = new URL(location, BASE).searchParams.get("subid") || "";
  const ct = /ct=([^;]+)/.exec(setCookie)?.[1] ?? "";
  return {
    status: res.status,
    location,
    clickId: subid || ct,
    colo: coloOf(res.headers.get("cf-ray")),
    ...parseServerTiming(res.headers.get("server-timing")),
  };
}

function summarize(samples, key) {
  const out = {};
  for (const sample of samples) out[sample[key] ?? "unknown"] = (out[sample[key] ?? "unknown"] ?? 0) + 1;
  return out;
}

async function ensureOffer(token, name, url, extra = {}) {
  const list = await api(`/api/admin/offers?limit=200`, { token });
  const rows = list.json?.rows ?? [];
  const found = rows.find((row) => row.name === name);
  if (found) {
    const put = await api(`/api/admin/offers/${found.id}`, {
      method: "PUT",
      token,
      body: { name, url, status: "active", ...extra },
    });
    if (put.status !== 200) throw new Error(`更新 ${name} 失败: ${put.status} ${JSON.stringify(put.json)}`);
    return put.json?.row ?? { ...found, ...extra, url };
  }
  const created = await api(`/api/admin/offers`, {
    method: "POST",
    token,
    body: { name, url, status: "active", ...extra },
  });
  if (created.status !== 200 && created.status !== 201) {
    throw new Error(`创建 ${name} 失败: ${created.status} ${JSON.stringify(created.json)}`);
  }
  return created.json?.row;
}

async function main() {
  const login = await api("/api/admin/auth/login", { method: "POST", body: { username: USER, password: PASS } });
  const token = login.json?.token;
  if (login.status !== 200 || !token) throw new Error(`登录失败: ${login.status}`);

  const suffix = Date.now();
  const urlA = `https://example.com/${TAG}-a-${suffix}`;
  const urlB = `https://example.com/${TAG}-b-${suffix}`;

  // 1) 探针实体：offerB 无 cap；offerA 开 cap + 替代链 → offerB
  const offerB = await ensureOffer(token, `${TAG}-offerB`, urlB, {
    conversion_cap_enabled: 0,
    daily_cap: null,
    total_cap: null,
    alternative_offer_id: null,
  });
  const capBefore = await api(`/api/admin/offers/${offerB.id}/capacity`, { token });
  void capBefore;

  // 先把 offerA 的 cap 关掉并指向 offerB，读出当前 total_used，再把 total_cap 设为 used+1
  const offerA = await ensureOffer(token, `${TAG}-offerA`, urlA, {
    conversion_cap_enabled: 0,
    daily_cap: null,
    total_cap: null,
    alternative_offer_id: String(offerB.id),
  });
  const capRead = await api(`/api/admin/offers/${offerA.id}/capacity`, { token });
  const usedBefore = Number(capRead.json?.capacity?.total?.used ?? 0);
  const targetCap = usedBefore + 1;

  const campList = await api(`/api/admin/campaigns?limit=200`, { token });
  let camp = (campList.json?.rows ?? []).find((row) => row.name === `${TAG}-camp`);
  if (!camp) {
    const created = await api(`/api/admin/campaigns`, {
      method: "POST",
      token,
      body: { name: `${TAG}-camp`, default_offer_id: String(offerA.id), state: "active" },
    });
    camp = created.json?.row;
  } else {
    await api(`/api/admin/campaigns/${camp.id}`, {
      method: "PUT",
      token,
      body: { name: camp.name, default_offer_id: String(offerA.id), state: "active" },
    });
  }
  if (!camp?.id) throw new Error("准备 Campaign 失败");

  const flowList = await api(`/api/admin/flows?campaign_id=${camp.id}&limit=50`, { token });
  let flow = (flowList.json?.rows ?? []).find((row) => row.name === `${TAG}-flow`);
  if (!flow) {
    const created = await api(`/api/admin/flows`, {
      method: "POST",
      token,
      body: {
        name: `${TAG}-flow`,
        campaign_id: String(camp.id),
        offer_id: String(offerA.id),
        is_default: 1,
        state: "active",
      },
    });
    flow = created.json?.row;
  } else {
    await api(`/api/admin/flows/${flow.id}`, {
      method: "PUT",
      token,
      body: { offer_id: String(offerA.id), state: "active", is_default: 1 },
    });
  }
  if (!flow?.id) throw new Error("准备 Flow 失败");

  const clickUrl = `${BASE}/c/${camp.id}`;
  console.log(`[cap-probe] click=${clickUrl}`);
  console.log(`[cap-probe] offerA=${offerA.id} url=${urlA}`);
  console.log(`[cap-probe] offerB=${offerB.id} url=${urlB}`);
  console.log(`[cap-probe] total_used(before)=${usedBefore} → total_cap 将设为 ${targetCap}`);

  // 2) 预热：确认当前放行 offerA
  const warm = [];
  for (let i = 0; i < 6; i += 1) warm.push(await hitClick(clickUrl));
  const warmOnA = warm.filter((r) => r.location.includes(`${TAG}-a-${suffix}`)).length;
  console.log(
    `[cap-probe] 预热 ${warm.length} 次：放行 offerA ${warmOnA}/${warm.length}；cap-src=${JSON.stringify(summarize(warm, "capSrc"))} colo=${JSON.stringify(summarize(warm, "colo"))}`,
  );
  if (warmOnA === 0) throw new Error("预热未放行 offerA，无法继续（检查 flow/offer 状态）");

  // 3) 打开 cap（total_cap = used + 1），确认仍放行
  const capOn = await api(`/api/admin/offers/${offerA.id}`, {
    method: "PUT",
    token,
    body: {
      name: `${TAG}-offerA`,
      url: urlA,
      status: "active",
      conversion_cap_enabled: 1,
      daily_cap: null,
      total_cap: targetCap,
      alternative_offer_id: String(offerB.id),
    },
  });
  if (capOn.status !== 200) throw new Error(`打开 cap 失败: ${capOn.status} ${JSON.stringify(capOn.json)}`);
  await sleep(1500);
  const afterCapOn = await hitClick(clickUrl);
  console.log(
    `[cap-probe] 打开 cap 后仍放行 offerA: ${afterCapOn.location.includes(`${TAG}-a-${suffix}`)}（cap-src=${afterCapOn.capSrc} colo=${afterCapOn.colo}）`,
  );

  // 4) 触顶：真实 postback 转化（写 D1 计数器 + write-through 缓存）
  const convClick = await hitClick(clickUrl);
  if (!convClick.clickId) throw new Error(`未取到 click_id（location=${convClick.location.slice(0, 120)}）`);
  const conversionId = `cap-probe-${suffix}`;
  const tWriteStart = performance.now();
  const post = await fetch(`${BASE}/api/postback`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-postback-key": POSTBACK_KEY },
    body: JSON.stringify({
      // 注意：JSON body 只认 canonical 字段名（clickId / conversionId）；
      // `click_id` / `conversion_id` 等别名只从 **query 参数** 读取（postback.ts normalizedBody）。
      clickId: convClick.clickId,
      conversionId,
      status: "approved",
      payout: 1,
      currency: "USD",
    }),
    signal: AbortSignal.timeout(20000),
  });
  const postJson = await post.json().catch(() => null);
  const tWriteDone = performance.now();
  console.log(
    `[cap-probe] postback status=${post.status} ok=${postJson?.ok} 写入耗时=${(tWriteDone - tWriteStart).toFixed(0)}ms body=${JSON.stringify(postJson).slice(0, 200)}`,
  );
  if (post.status >= 400) throw new Error("postback 失败，无法继续");

  const capAfter = await api(`/api/admin/offers/${offerA.id}/capacity`, { token });
  const usedAfter = Number(capAfter.json?.capacity?.total?.used ?? -1);
  const exhausted = Boolean(capAfter.json?.capacity?.exhausted);
  console.log(
    `[cap-probe] D1 计数：total_used ${usedBefore} → ${usedAfter}，exhausted=${exhausted}（cap=${targetCap}）`,
  );
  if (!exhausted) throw new Error("转化未使 offer 触顶（capacity_counted 未生效或状态不被计入）");

  // 5) 轮询：多久边缘开始放行 offerB
  const polls = [];
  const t0 = performance.now();
  let firstSwitchMs = null;
  let lastOnAMs = 0;
  while (performance.now() - t0 <= POLL_MAX_MS) {
    const r = await hitClick(clickUrl);
    const t = performance.now() - t0;
    const onA = r.location.includes(`${TAG}-a-${suffix}`);
    const onB = r.location.includes(`${TAG}-b-${suffix}`);
    polls.push({ t: Math.round(t), status: r.status, onA, onB, capSrc: r.capSrc, colo: r.colo, workerMs: r.workerMs });
    if (!onA) {
      if (firstSwitchMs === null) firstSwitchMs = t;
    } else {
      lastOnAMs = t;
    }
    // 连续 5s 全部不再放行 offerA → 认为收敛
    const recent = polls.filter((p) => p.t >= t - 5000);
    if (recent.length >= 10 && recent.every((p) => !p.onA)) break;
    await sleep(POLL_INTERVAL_MS);
  }

  const at = (ms) => {
    const window = polls.filter((p) => p.t <= ms);
    if (!window.length) return null;
    const onA = window.filter((p) => p.onA).length;
    return { samples: window.length, onA, onARatio: Number(((onA / window.length) * 100).toFixed(1)) };
  };
  const summary = {
    at: new Date().toISOString(),
    base: BASE,
    offerA: offerA.id,
    offerB: offerB.id,
    totalCap: targetCap,
    usedBefore,
    usedAfter,
    writeMs: Math.round(tWriteDone - tWriteStart),
    firstSwitchMs: firstSwitchMs === null ? null : Math.round(firstSwitchMs),
    lastStillOnAMs: Math.round(lastOnAMs),
    polls: polls.length,
    stillOnA: { "10s": at(10_000), "30s": at(30_000), "60s": at(60_000), "120s": at(120_000) },
    capSrc: summarize(polls, "capSrc"),
    colo: summarize(polls, "colo"),
  };
  console.log("\n=== 转化写 D1 → 边缘容量判定生效 ===");
  console.log(`  写入耗时: ${summary.writeMs}ms`);
  console.log(`  首次观察到不再放行 offerA: ${summary.firstSwitchMs ?? "未观察到"}ms`);
  console.log(`  最后一次仍放行 offerA:    ${summary.lastStillOnAMs}ms`);
  console.log(`  仍放行 offerA 的比例: ${JSON.stringify(summary.stillOnA)}`);
  console.log(`  cap-src 分布: ${JSON.stringify(summary.capSrc)}`);
  console.log(`  colo 分布:    ${JSON.stringify(summary.colo)}`);

  // 6) 恢复：管理端调高 cap（offer epoch bump 路径），测恢复放行耗时
  const raise = await api(`/api/admin/offers/${offerA.id}`, {
    method: "PUT",
    token,
    body: {
      name: `${TAG}-offerA`,
      url: urlA,
      status: "active",
      conversion_cap_enabled: 1,
      daily_cap: null,
      total_cap: usedAfter + 1000,
      alternative_offer_id: String(offerB.id),
    },
  });
  const tRaise = performance.now();
  let recoveredMs = null;
  if (raise.status === 200) {
    while (performance.now() - tRaise <= 60_000) {
      const r = await hitClick(clickUrl);
      if (r.location.includes(`${TAG}-a-${suffix}`)) {
        recoveredMs = Math.round(performance.now() - tRaise);
        break;
      }
      await sleep(POLL_INTERVAL_MS);
    }
  }
  console.log(
    `\n=== 管理端调高 cap → 恢复放行 ===\n  恢复耗时: ${recoveredMs === null ? ">60000ms 未恢复" : `${recoveredMs}ms`}`,
  );

  if (JSON_OUT) {
    const file = resolve(process.cwd(), JSON_OUT);
    writeFileSync(file, JSON.stringify({ summary, recoveredMs, polls }, null, 2), "utf8");
    console.log(`\n[json] ${file}`);
  }
}

main().catch((error) => {
  console.error("[cap-probe] fatal:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});

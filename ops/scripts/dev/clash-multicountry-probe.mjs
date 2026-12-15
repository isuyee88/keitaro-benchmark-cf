#!/usr/bin/env node
/**
 * clash-multicountry-probe.mjs —— 用本地 Clash 的多国节点验证 p.isuyee.com 点击响应。
 *
 * 做三件事：切换到 Clash `global` 模式 → 逐国选择节点（每节点新建/关闭代理连接，避免连接复用导致
 * 出口 IP 不切换）→ 采集 Cloudflare trace 的真实出口 IP/国家/colo 与点击响应的 Server-Timing；
 * 结束后无条件恢复原模式与原 GLOBAL 选择。仅用于跨地区边缘缓存 / 埋点 / 耗时的辅助核验。
 *
 * 用法：
 *   node ops/scripts/dev/clash-multicountry-probe.mjs [--nodes "🇯🇵 V日本 04,🇺🇸 V美国 03"]
 *        [--campaigns 59,61] [--base-url https://p.isuyee.com] [--proxy http://127.0.0.1:7897]
 *        [--out tmp/clash-probe-<ts>.json]
 * 凭据：CLASH_SECRET 或自动读取本机 Clash Verge 配置（见 clash-api.mjs）；可用 CLASH_API/CLASH_PROXY 覆盖。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { ProxyAgent, fetch as undiciFetch } from "undici";

import { createClashClient } from "./clash-api.mjs";

const arg = (name, fallback = "") => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const DEFAULT_NODES = [
  "🇭🇰 V香港 06",
  "🇹🇼 V台湾 03",
  "🇯🇵 V日本 04",
  "🇸🇬 V新加坡 02",
  "🇺🇸 V美国 03",
  "🇨🇦 V加拿大",
  "🇩🇪 V德国",
  "🇬🇧 V英国",
];
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";
const proxyUrl = arg("proxy", process.env.CLASH_PROXY || "http://127.0.0.1:7897");
const baseUrl = arg("base-url", process.env.TRACK_BASE || "https://p.isuyee.com").replace(/\/$/, "");
const campaigns = arg("campaigns", "59,61")
  .split(",")
  .map((s) => Number(s.trim()))
  .filter(Boolean);
const nodes = arg("nodes")
  ? arg("nodes")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
  : DEFAULT_NODES;
const outPath = arg("out", `tmp/clash-probe-${Date.now()}.json`);

const span = (text, re) => (re.exec(text) || [])[1] || null;

async function trace(agent) {
  const res = await undiciFetch("https://www.cloudflare.com/cdn-cgi/trace", {
    dispatcher: agent,
    headers: { "user-agent": UA },
  });
  const map = Object.fromEntries(
    (await res.text())
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const i = line.indexOf("=");
        return [line.slice(0, i), line.slice(i + 1)];
      }),
  );
  return { ip: map.ip, loc: map.loc, colo: map.colo };
}

async function probe(agent, campaign) {
  const t0 = performance.now();
  const res = await undiciFetch(`${baseUrl}/c/${campaign}`, {
    method: "GET",
    redirect: "manual",
    dispatcher: agent,
    headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml" },
  });
  const clientMs = Math.round(performance.now() - t0);
  const headers = {};
  for (const [k, v] of res.headers) headers[k] = v;
  await res.arrayBuffer().catch(() => {});
  const st = headers["server-timing"] || "";
  return {
    campaign,
    status: res.status,
    clientMs,
    workerMs: Number((/worker;dur=([\d.]+)/.exec(st) || [])[1] || NaN),
    cfgSrc: (/cfg-src:([a-z0-9]+)/.exec(st) || [])[1] || null,
    cfgTtl: span(st, /cfg-ttl:(\d+)/),
    tunDebug: (/tun-debug:([^,|]+)/.exec(st) || [])[1]?.trim() || null,
    kernel: (/kernel:([a-z0-9:]+)/.exec(st) || [])[1] || null,
    ipdbMs: Number((/ipdb;dur=([\d.]+)/.exec(st) || [])[1] || NaN),
    serverTiming: st,
    location: (headers.location || "").slice(0, 200),
    hasSetCookie: Boolean(headers["set-cookie"]),
  };
}

function fmt(r) {
  if (r.error) return `ERR ${r.error}`;
  return `status=${r.status} worker=${r.workerMs}ms cfgSrc=${r.cfgSrc} cfgTtl=${r.cfgTtl} tun=${r.tunDebug} kernel=${r.kernel} ipdb=${r.ipdbMs}ms`;
}

async function main() {
  const clash = createClashClient();
  const previous = await clash.snapshot();
  const startedAt = new Date().toISOString();
  const results = [];
  let restoreError = null;
  try {
    await clash.setMode("global");
    for (const node of nodes) {
      await clash.selectNode(node);
      await sleep(900);
      const selected = await clash.getGlobal();
      let record = null;
      for (let attempt = 0; attempt < 2 && !record; attempt += 1) {
        const agent = new ProxyAgent(proxyUrl);
        try {
          const exit = await trace(agent);
          if (!exit?.ip) throw new Error("empty trace");
          const probes = [];
          for (const campaign of campaigns) probes.push(await probe(agent, campaign));
          record = { node, selected, exit, probes };
        } catch (error) {
          if (attempt === 1) {
            const message = String(error?.message || error);
            record = { node, selected, exit: { error: message }, probes: [{ error: message }] };
          } else {
            await sleep(1500);
          }
        } finally {
          await agent.close().catch(() => {});
        }
      }
      results.push(record);
      console.log(
        `[${node}] exit=${record.exit.ip}/${record.exit.loc}/${record.exit.colo} | ` +
          record.probes.map((p) => `c${p.campaign} ${fmt(p)}`).join(" | "),
      );
    }
  } finally {
    try {
      await clash.selectNode(previous.node);
      await clash.setMode(previous.mode);
    } catch (error) {
      restoreError = String(error?.message || error);
    }
  }
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(
    outPath,
    JSON.stringify(
      {
        startedAt,
        finishedAt: new Date().toISOString(),
        previousMode: previous.mode,
        previousNode: previous.node,
        restoreError,
        results,
      },
      null,
      2,
    ),
    "utf8",
  );
  console.log(`saved ${outPath}`);
  const after = await clash.snapshot();
  console.log(`restored: mode=${after.mode} (was ${previous.mode}), GLOBAL=${after.node} (was ${previous.node})`);
}

await main();

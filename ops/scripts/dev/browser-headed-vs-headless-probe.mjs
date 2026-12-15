#!/usr/bin/env node
/**
 * browser-headed-vs-headless-probe.mjs —— 真实 Chrome（有头）与无头 Chromium 并行点击验证。
 *
 * 同一 Clash 国家节点下，两种浏览器同时访问 /c/<campaign>，记录：状态码、请求头（UA/sec-ch-ua 等）、
 * Server-Timing 关键 span（worker/cfg-src/cfg-ttl/tun-debug/kernel/ipdb）、下发的 Cookie 与 navigator 信息。
 * 用于确认 bot 判定/埋点/缓存路径在真实浏览器与无头浏览器之间的差异；结束恢复 Clash 原模式与节点。
 *
 * 用法：
 *   node ops/scripts/dev/browser-headed-vs-headless-probe.mjs [--nodes "🇯🇵 V日本 04,🇺🇸 V美国 03"]
 *        [--campaigns 59,61] [--base-url https://p.isuyee.com] [--proxy http://127.0.0.1:7897]
 *        [--out tmp/browser-parity-probe-<ts>.json]
 * 依赖：playwright + 本机 Chrome（有头）；Clash secret 见 clash-api.mjs。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { chromium } from "playwright";

import { createClashClient } from "./clash-api.mjs";

const arg = (name, fallback = "") => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
};

const DEFAULT_NODES = ["🇯🇵 V日本 04", "🇺🇸 V美国 03"];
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
const outPath = arg("out", `tmp/browser-parity-probe-${Date.now()}.json`);

const pickHeader = (headers, name) => {
  if (!headers) return null;
  const found = Object.entries(headers).find(([key]) => key.toLowerCase() === name.toLowerCase());
  return found ? found[1] : null;
};
const span = (text, re) => (text ? (re.exec(text) || [])[1] || null : null);

async function launch(kind) {
  const base = { proxy: { server: proxyUrl } };
  if (kind === "headed") {
    try {
      return await chromium.launch({ ...base, headless: false, channel: "chrome" });
    } catch {
      return await chromium.launch({ ...base, headless: false });
    }
  }
  return chromium.launch({ ...base, headless: true });
}

async function runBrowser({ label, kind, node, campaign }) {
  const browser = await launch(kind);
  try {
    const context = await browser.newContext({ locale: "en-US" });
    const page = await context.newPage();
    const info = await page.evaluate(() => ({
      userAgent: navigator.userAgent,
      webdriver: navigator.webdriver,
      languages: navigator.languages,
      platform: navigator.platform,
    }));
    const records = [];
    page.on("response", (res) => {
      if (!res.url().includes(`p.isuyee.com/c/${campaign}`)) return;
      const request = res.request();
      records.push(
        res.allHeaders().then((responseHeaders) => ({
          url: res.url(),
          status: res.status(),
          requestHeaders: request.headers(),
          responseHeaders,
        })),
      );
    });
    await page.route("**/*", (route) => {
      if (route.request().url().startsWith(`${baseUrl}/`)) route.continue();
      else route.abort();
    });
    const t0 = performance.now();
    await page.goto(`${baseUrl}/c/${campaign}`, { waitUntil: "commit", timeout: 25000 }).catch(() => {});
    await sleep(800);
    const elapsedMs = Math.round(performance.now() - t0);
    const cookies = await context.cookies(baseUrl).catch(() => []);
    const responses = (await Promise.all(records)).slice(0, 2);
    return { label, kind, node, campaign, info, elapsedMs, tracker: responses[0] ?? null, responses, cookies };
  } finally {
    await browser.close().catch(() => {});
  }
}

function summarize(run) {
  const res = run.tracker;
  const st = pickHeader(res?.responseHeaders, "server-timing") || "";
  return {
    status: res?.status ?? null,
    workerMs: Number(span(st, /worker;dur=([\d.]+)/) || NaN),
    cfgSrc: span(st, /cfg-src:([a-z0-9]+)/),
    cfgTtl: span(st, /cfg-ttl:(\d+)/),
    tunDebug: span(st, /tun-debug:([^,|]+)/)?.trim() ?? null,
    kernel: span(st, /kernel:([a-z0-9:]+)/),
    headlessUa: run.info.userAgent.includes("HeadlessChrome"),
    webdriver: run.info.webdriver,
    cookieNames: run.cookies.map((c) => c.name),
    serverTiming: st,
  };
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
      await sleep(1000);
      const selected = await clash.getGlobal();
      for (const campaign of campaigns) {
        const [headed, headless] = await Promise.all([
          runBrowser({ label: "headed-chrome", kind: "headed", node, campaign }),
          runBrowser({ label: "headless-chromium", kind: "headless", node, campaign }),
        ]);
        results.push({ node, selected, campaign, headed, headless });
        console.log(
          `[${node}] c${campaign} headed=${JSON.stringify(summarize(headed))} headless=${JSON.stringify(summarize(headless))}`,
        );
      }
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

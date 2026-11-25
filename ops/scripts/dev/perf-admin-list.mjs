#!/usr/bin/env node
// perf-admin-list.mjs —— 管理端实体列表延迟实测（响应头 Server-Timing 口径）。
// 需要真实登录态：ADMIN_TOKEN 环境变量，或本机 Edge CDP(9222) 已登录标签的 localStorage admin.token。
// 用法：node ops/scripts/dev/perf-admin-list.mjs [--runs 6] [--threshold-ms 100] [--base https://p.isuyee.com]
//
// 只看 Worker 处理耗时（Server-Timing: total;dur=），不含客户端到边缘的 RTT 与下载时间。
// 本地 D1 没有副本，延迟只能在部署后的远端量；本地跑仅验证脚本自身。
import path from "node:path";
import { pathToFileURL } from "node:url";

export function parseServerTiming(header) {
  const m = /(?:^|,)\s*total;dur=([\d.]+)/.exec(header ?? "");
  return m ? Number(m[1]) : null;
}

export function p50(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

export function withinThreshold(values, thresholdMs) {
  return thresholdMs == null || p50(values) <= thresholdMs;
}

const VARIANTS = [
  ["offers-250-cap", "limit=250&offset=0&include_capacity=1&sort=created_at&order=desc"],
  ["offers-250", "limit=250&offset=0&sort=created_at&order=desc"],
  ["offers-1-cap", "limit=1&offset=0&include_capacity=1&sort=created_at&order=desc"],
];

async function readToken() {
  if (process.env.ADMIN_TOKEN) return process.env.ADMIN_TOKEN;
  const tabs = await (await fetch("http://127.0.0.1:9222/json")).json();
  const tab = tabs.find((t) => t.type === "page" && (t.url || "").startsWith("https://p.isuyee.com"));
  if (!tab) throw new Error("ADMIN_TOKEN 未设置，且 Edge 9222 没有已登录的 p.isuyee.com 标签");
  const ws = new WebSocket(tab.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener("open", resolve, { once: true });
    ws.addEventListener("error", reject, { once: true });
  });
  const token = await new Promise((resolve) => {
    const onMessage = ({ data }) => {
      const msg = JSON.parse(data.toString());
      if (msg.id === 1) {
        ws.removeEventListener("message", onMessage);
        resolve(msg.result?.result?.value);
      }
    };
    ws.addEventListener("message", onMessage);
    ws.send(
      JSON.stringify({
        id: 1,
        method: "Runtime.evaluate",
        params: { expression: "localStorage.getItem('admin.token')", returnByValue: true },
      }),
    );
  });
  ws.close();
  return token;
}

async function main() {
  const arg = (name, fallback) => {
    const i = process.argv.indexOf(name);
    return i === -1 ? fallback : process.argv[i + 1];
  };
  const base = arg("--base", "https://p.isuyee.com");
  const runs = Number(arg("--runs", "6"));
  const thresholdArg = arg("--threshold-ms", null);
  const threshold = thresholdArg == null ? null : Number(thresholdArg);
  const token = await readToken();
  if (!token) throw new Error("admin.token 为空");

  let failed = false;
  for (const [label, qs] of VARIANTS) {
    const worker = [];
    const total = [];
    for (let i = 0; i < runs; i++) {
      const t0 = performance.now();
      const res = await fetch(`${base}/api/admin/offers?${qs}`, { headers: { authorization: `Bearer ${token}` } });
      const body = await res.arrayBuffer();
      total.push(performance.now() - t0);
      const dur = parseServerTiming(res.headers.get("server-timing"));
      if (dur == null) throw new Error(`${label}: 响应缺少 Server-Timing`);
      worker.push(dur);
      if (i === 0) console.log(`${label}: bytes=${body.byteLength} status=${res.status}`);
    }
    console.log(
      `${label}: worker p50=${p50(worker).toFixed(0)}ms [${worker.map((v) => v.toFixed(0)).join(",")}] total p50=${p50(total).toFixed(0)}ms`,
    );
    if (label === "offers-250-cap" && !withinThreshold(worker, threshold)) failed = true;
  }
  if (failed) {
    console.error(`[perf-admin-list] FAIL: offers-250-cap worker p50 超过 ${threshold}ms`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();

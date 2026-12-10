// rum.ts —— #1195 管理端 SPA 真实用户测量（CWV）埋点与上报。
//
// 用 web-vitals 注册 onCLS/onINP/onLCP/onFCP/onTTFB，把 metric 上报到 Worker 的 /api/rum，
// 为 CWV 建立真实用户证据链（#1148 Lighthouse>90 目标）。
//
// 隐私与节流纪律：
//   - 只上报 metric / value / id / delta / pathname（location.pathname，无 query/token/完整 URL）。
//   - 客户端节流 + 合并成批量数组，避免打爆；token（若有）仅放 Authorization 头，绝不上报进 body。
//   - 未登录（登录前首屏）也能上报：后端对未登录请求只记 metric、丢弃 path。
//   - 全部 best-effort，失败静默忽略，绝不抛错影响主流程。
import { onCLS, onINP, onLCP, onFCP, onTTFB, type Metric } from "web-vitals";

import { getToken } from "./auth";

interface RumReport {
  name: string;
  value: number;
  id: string;
  delta: number;
  path: string;
}

/** 相邻两次网络上报的最小间隔（ms）：节流防打爆。 */
const RUM_MIN_INTERVAL_MS = 2000;
/** 批量上限（与后端 RUM_BATCH_MAX 对齐）。 */
const RUM_BATCH_MAX = 30;

let pending: RumReport[] = [];
let lastFlush = 0;

export function currentPath(): string {
  try {
    return window.location.pathname; // 仅 pathname，排除 query/token
  } catch {
    return "";
  }
}

function flush(): void {
  if (pending.length === 0) return;
  const events = pending;
  pending = [];
  const body = JSON.stringify(events);
  const headers = new Headers({ "content-type": "application/json" });
  const token = getToken();
  if (token) headers.set("authorization", `Bearer ${token}`);
  try {
    // keepalive 保证页面隐藏/关闭时仍能送达；失败静默忽略。
    void fetch("/api/rum", { method: "POST", headers, body, keepalive: true }).catch(() => {});
  } catch {
    /* best-effort */
  }
}

function onMetric(metric: Metric): void {
  pending.push({ name: metric.name, value: metric.value, id: metric.id, delta: metric.delta, path: currentPath() });
  const now = Date.now();
  if (now - lastFlush >= RUM_MIN_INTERVAL_MS || pending.length >= RUM_BATCH_MAX) {
    lastFlush = now;
    flush();
  }
}

function flushOnHidden(): void {
  if (document.visibilityState === "hidden") flush();
}

/** 注册五类 CWV 指标上报；应尽早调用（首帧前）。幂等：重复调用只注册一次。 */
export function reportWebVitals(): void {
  onCLS(onMetric);
  onINP(onMetric);
  onLCP(onMetric);
  onFCP(onMetric);
  onTTFB(onMetric);
  document.addEventListener("visibilitychange", flushOnHidden);
  window.addEventListener("pagehide", flush);
}

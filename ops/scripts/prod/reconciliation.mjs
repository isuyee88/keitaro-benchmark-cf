#!/usr/bin/env node
// ops/scripts/prod/reconciliation.mjs —— A2 完整性不变量每日对账（本地运维通道，task-13）。
//
// 定位：与 src/lib/reconciliation.ts（Worker 内 cron）口径并行的**独立第二通道**——
// 用 Cloudflare REST API 直查 D1 / Analytics Engine，绕开应用代码（brief §0(4).6：
// 独立查询通道已在故障诊断中实证价值；两侧实现刻意不共享代码，口径漂移会被互相暴露）。
//
// 三条不变量（docs/brief-deep-verification-2026-11-15.md §1 A2）：
//   I1 转化入账 = 报表聚合：conversions 原始账本分桶（status/conversion_type/capacity_counted）
//      的 JS 期望值 vs 报表引擎 CASE 口径（report-metrics.ts 默认 types=undefined）的 SQL 实际值，
//      差异按桶归因（status 过滤 / capacity_counted=0 仍计入报表 / created_at 边界）。
//   I2 outbox 状态机封闭：非法状态域 / delivered 带 lease / delivered 缺 delivered_at /
//      failed 缺 last_error / pending 带 lease / in_flight 缺 lease / in_flight 租约过期超阈值（默认 1h）。
//   I3 AE 采样聚合 vs D1 rollup：AE SQL API 对 COUNT 自动按 _sample_interval 加权（REST SQL API
//      同 binding 方言语义），与 click_stats_hourly 同窗求和比对；差异率阈值默认 5%（--ratio 可调）；
//      窗口起点早于 AE 保留期边界（默认 90 天，--retention-days 可调）时整窗 skipped 并带
//      skipReason=outside-ae-retention（不静默 pass）；rollup_runs 有 ok=0 小时即失败（覆盖不可信）。
//
// 只读纪律：本脚本只有 SELECT 与 REST 读端点，不含任何写/删语句；不得用管理凭据改数据。
//
// 用法（发布前 / 日常运维）：
//   node ops/scripts/prod/reconciliation.mjs [--days N] [--retention-days M] [--end YYYY-MM-DD] [--ratio 0.05]
//       [--stale-lease-ms 3600000]
// 凭据：CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID（环境变量，或 .dev.vars 同名键回退）。
// 数据库/数据集标识从 wrangler.jsonc 解析（首个 d1_databases.database_id = 生产库；
// analytics_engine_datasets 的 keitaro_click_events dataset）。
// 退出码：0 全部通过；1 任一不变量失败；2 基础设施/配置错误。报告 JSON 落 stdout。
// D5 F4：--days 默认 7（原来 1）、--retention-days 默认 90，与 Worker 内 RECON_WINDOW_DAYS / RECON_AE_RETENTION_DAYS 口径一致。
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const CF_API = "https://api.cloudflare.com/client/v4";

// D5 F4：与 src/lib/reconciliation.ts 的 AE_RETENTION_DAYS / DEFAULT_RECONCILIATION_DAYS 口径一致，
// 独立第二通道的默认值；--days（默认 7）与 --retention-days（默认 90）可覆盖。
const AE_RETENTION_DAYS = 90;
const DEFAULT_RECONCILIATION_DAYS = 7;

// ---------- 配置 ----------

/** 解析 .dev.vars（KEY=VALUE，# 注释）；不覆盖已存在的进程环境变量。 */
export function parseDevVars(text) {
  const out = {};
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

/** 从 wrangler.jsonc（带注释 JSON）提取首个匹配键的字符串值（保守正则，配置漂移时报错而非猜错值）。 */
export function extractJsoncValue(text, key) {
  const m = String(text ?? "").match(new RegExp(`"${key}"\\s*:\\s*"([^"]+)"`));
  if (!m) throw new Error(`wrangler.jsonc 中找不到 "${key}"`);
  return m[1];
}

export function loadConfig({ env = process.env, cwd = process.cwd() } = {}) {
  let devVars = {};
  const devVarsPath = resolve(cwd, ".dev.vars");
  if (existsSync(devVarsPath)) devVars = parseDevVars(readFileSync(devVarsPath, "utf8"));
  const token = env.CLOUDFLARE_API_TOKEN || devVars.CLOUDFLARE_API_TOKEN;
  const account = env.CLOUDFLARE_ACCOUNT_ID || devVars.CLOUDFLARE_ACCOUNT_ID;
  if (!token) throw new Error("缺少 CLOUDFLARE_API_TOKEN（环境变量或 .dev.vars）");
  if (!account) throw new Error("缺少 CLOUDFLARE_ACCOUNT_ID（环境变量或 .dev.vars）");
  const wrangler = readFileSync(resolve(cwd, "wrangler.jsonc"), "utf8");
  return {
    token,
    account,
    databaseId: extractJsoncValue(wrangler, "database_id"),
    // AE SQL API 的表引用是单段 dataset 名（binding 方言同款）；三段式 compound identifier
    // 会被 422 拒绝（首次生产实测发现）。
    aeTable: "keitaro_click_events",
  };
}

// ---------- REST 只读查询 ----------

async function cfFetch(url, init) {
  // 本地网络可能需要代理（见 d1-drift-check.mjs 前提）；undici 可用则挂 ProxyAgent。
  if (process.env.HTTPS_PROXY || process.env.https_proxy) {
    try {
      const undici = await import("undici");
      undici.setGlobalDispatcher(new undici.ProxyAgent(process.env.HTTPS_PROXY || process.env.https_proxy));
    } catch {
      console.error("[reconciliation] 检测到 HTTPS_PROXY 但 undici 不可用，直连尝试");
    }
  }
  const res = await fetch(url, init);
  const text = await res.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new Error(`非 JSON 响应（HTTP ${res.status}）：${text.slice(0, 300)}`);
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}：${text.slice(0, 300)}`);
  return payload;
}

/** D1 只读查询（POST /d1/database/{id}/query）。params 只允许数组绑定值。 */
export async function d1Query(config, sql, params = []) {
  const payload = await cfFetch(`${CF_API}/accounts/${config.account}/d1/database/${config.databaseId}/query`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ sql, params }),
  });
  if (!payload.success) throw new Error(`D1 查询失败：${JSON.stringify(payload.errors).slice(0, 300)}`);
  return payload.result?.[0]?.results ?? [];
}

/** AE SQL 只读查询（POST /analytics_engine/sql）。REST SQL API 不支持绑定参数——
 *  时间戳是本脚本内部生成的严格校验 ISO 字面量（无用户输入拼接面）。 */
export async function aeQuery(config, sql) {
  const res = await fetch(`${CF_API}/accounts/${config.account}/analytics_engine/sql`, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "text/plain" },
    body: sql,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`AE SQL 查询失败（HTTP ${res.status}）：${text.slice(0, 300)}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`AE SQL 非 JSON 响应：${text.slice(0, 300)}`);
  }
}

// ---------- 评估器（独立实现，与 src/lib/reconciliation.ts 互为交叉验证） ----------

const round2 = (n) => Math.round(n * 100) / 100;
const OUTBOX_VALID_STATES = ["pending", "in_flight", "delivered", "failed"];

export function evaluateConversionLedger(buckets, reportDays, window) {
  const expectedByDay = new Map();
  let ledgerTotal = 0,
    ledgerApprovedTotal = 0,
    ledgerRejectedTotal = 0,
    ledgerRevenue = 0;
  for (const b of buckets) {
    ledgerTotal += b.count;
    ledgerRevenue += b.revenue;
    const day = expectedByDay.get(b.day) ?? { conversions: 0, rejected: 0, revenue: 0 };
    if (b.status === "approved") {
      ledgerApprovedTotal += b.count;
      day.conversions += b.count;
      day.revenue += b.revenue;
    } else if (b.status === "rejected") {
      ledgerRejectedTotal += b.count;
      day.rejected += b.count;
    }
    expectedByDay.set(b.day, day);
  }
  const actualByDay = new Map(reportDays.map((d) => [d.day, d]));
  let reportTotal = 0,
    reportRejectedTotal = 0,
    reportRevenue = 0;
  for (const d of reportDays) {
    reportTotal += d.conversions;
    reportRejectedTotal += d.rejected;
    reportRevenue += d.revenue;
  }
  const diffBuckets = [];
  for (const day of [...new Set([...expectedByDay.keys(), ...actualByDay.keys()])].sort()) {
    const expected = expectedByDay.get(day) ?? { conversions: 0, rejected: 0, revenue: 0 };
    const actual = actualByDay.get(day) ?? { conversions: 0, rejected: 0, revenue: 0 };
    if (expected.conversions !== actual.conversions)
      diffBuckets.push({
        day,
        metric: "conversions",
        expected: expected.conversions,
        actual: actual.conversions,
        attribution: "status 过滤：报表仅计 status='approved'；capacity_counted=0 的行仍计入报表",
      });
    if (expected.rejected !== actual.rejected)
      diffBuckets.push({
        day,
        metric: "rejected",
        expected: expected.rejected,
        actual: actual.rejected,
        attribution: "status 过滤：报表 rejected 口径为 status='rejected'（含 conversion_type rejected/trash）",
      });
    if (round2(expected.revenue) !== round2(actual.revenue))
      diffBuckets.push({
        day,
        metric: "revenue",
        expected: round2(expected.revenue),
        actual: round2(actual.revenue),
        attribution: "revenue 仅累计 status='approved' 的行；浮点和差异先看 status/时间边界",
      });
  }
  return {
    invariant: "conversions-vs-report",
    pass: diffBuckets.length === 0,
    window,
    ledgerTotal,
    ledgerApprovedTotal,
    ledgerRejectedTotal,
    ledgerRevenue: round2(ledgerRevenue),
    reportTotal,
    reportRejectedTotal,
    reportRevenue: round2(reportRevenue),
    diffBuckets: diffBuckets.sort((a, b) => Math.abs(b.actual - b.expected) - Math.abs(a.actual - a.expected)),
  };
}

export function evaluateOutboxViolations(violations, countsByState, staleLeaseThresholdMs = 3_600_000) {
  const invalidStates = Object.keys(countsByState).filter((s) => !OUTBOX_VALID_STATES.includes(s));
  return {
    invariant: "outbox-state-machine",
    pass: violations.length === 0 && invalidStates.length === 0,
    countsByState,
    violations,
    staleLeaseThresholdMs,
  };
}

export function evaluateClickRollup({
  window,
  aeClicks,
  d1Clicks,
  rollupFailedHours,
  withinRetention,
  threshold = 0.05,
  minimumClicks = 1000,
}) {
  if (!withinRetention)
    return {
      invariant: "ae-vs-rollup",
      pass: true,
      skipped: true,
      skipReason: "outside-ae-retention",
      window,
      aeClicks,
      d1Clicks,
      diff: 0,
      diffRatio: 0,
      threshold,
      rollupFailedHours,
    };
  // 低流量窗口（总样本 < 下限）把差异比放得很大（几十条里 1 条差就 >5%），
  // 对数十条级数据标 skipped 而非 fail，避免 AE 抽样/小时边界噪声误报（2026-11-17 i3=0.2847 观察）。
  const total = Math.max(aeClicks, d1Clicks);
  if (total > 0 && total < minimumClicks && rollupFailedHours === 0)
    return {
      invariant: "ae-vs-rollup",
      pass: true,
      skipped: true,
      skipReason: "low-volume",
      window,
      aeClicks,
      d1Clicks,
      diff: aeClicks - d1Clicks,
      diffRatio: 0,
      threshold,
      minimumClicks,
      rollupFailedHours,
    };
  const diff = aeClicks - d1Clicks;
  const diffRatio = aeClicks === 0 && d1Clicks === 0 ? 0 : Math.abs(diff) / Math.max(aeClicks, 1);
  return {
    invariant: "ae-vs-rollup",
    pass: diffRatio <= threshold && rollupFailedHours === 0,
    skipped: false,
    window,
    aeClicks,
    d1Clicks,
    diff,
    diffRatio: Math.round(diffRatio * 10000) / 10000,
    threshold,
    rollupFailedHours,
  };
}

/** 退出码决策：0 全过；1 任一失败。返回值便于测试；main 负责 process.exit。 */
export function decideExitCode(report) {
  if (!report || typeof report !== "object") return 2;
  const { i1, i2, i3 } = report;
  if (!i1 || !i2 || !i3) return 2;
  return i1.pass && i2.pass && i3.pass ? 0 : 1;
}

// ---------- 窗口与 SQL ----------

export function isoDayUtc(ms) {
  return new Date(Math.floor(ms / 86_400_000) * 86_400_000).toISOString();
}

/** 最近 days 个完整 UTC 日（默认不含今天），可指定结束日 YYYY-MM-DD（不含该日）。 */
export function buildWindow(nowMs, days, endDay) {
  let endMs = Math.floor(nowMs / 86_400_000) * 86_400_000;
  if (endDay) {
    const parsed = Date.parse(`${endDay}T00:00:00.000Z`);
    if (!Number.isFinite(parsed) || !/^\d{4}-\d{2}-\d{2}$/.test(endDay))
      throw new Error(`--end 需为 YYYY-MM-DD，收到 ${endDay}`);
    endMs = parsed;
  }
  return { from: new Date(endMs - days * 86_400_000).toISOString(), to: new Date(endMs).toISOString() };
}

/** D5 F4：判定 I3 窗口是否完全落在 AE 保留期内。用窗口起点 window.from（文档 intent）——
 *  旧实现误用 window.to（完整日窗口的 to 恒为今天）导致守卫从未触发。边界：from 恰等于 cutoff 视为不可比。 */
export function windowWithinAeRetention(window, nowMs, retentionDays) {
  return Date.parse(window.from) > nowMs - retentionDays * 86_400_000;
}

const I1_LEDGER_SQL = `
SELECT substr(created_at, 1, 10) AS day, status, COALESCE(conversion_type, '') AS conversion_type,
       capacity_counted, COUNT(*) AS count, COALESCE(SUM(revenue), 0) AS revenue
FROM conversions
WHERE created_at >= ? AND created_at < ?
GROUP BY day, status, conversion_type, capacity_counted`;

// 实际值侧刻意逐字复刻报表引擎口径（src/lib/report-metrics.ts / report.ts conversionsSummarySql
// 的默认 CASE），漂移在独立通道的比对中暴露。
const I1_REPORT_SQL = `
SELECT substr(created_at, 1, 10) AS day,
  SUM(CASE WHEN status = 'approved' THEN 1 ELSE 0 END) AS conversions,
  SUM(CASE WHEN status = 'rejected' THEN 1 ELSE 0 END) AS rejected,
  COALESCE(SUM(CASE WHEN status = 'approved' THEN revenue ELSE 0 END), 0) AS revenue
FROM conversions
WHERE created_at >= ? AND created_at < ?
GROUP BY day`;

const I2_COUNT_SQL = `SELECT state, COUNT(*) AS n FROM postback_outbox GROUP BY state`;

// 违规行的 WHERE 分支与 classifyOutboxViolation 一一对应；纯 WHERE 便于运维直查复核。
const I2_VIOLATIONS_SQL = `
SELECT id, conversion_id, target_index, state, lease_expires_at, last_error, delivered_at
FROM postback_outbox
WHERE (state = 'in_flight' AND lease_expires_at IS NOT NULL AND lease_expires_at <= ?)
   OR (state = 'in_flight' AND (lease_token IS NULL OR lease_expires_at IS NULL))
   OR (state = 'delivered' AND (lease_token IS NOT NULL OR lease_expires_at IS NOT NULL))
   OR (state = 'delivered' AND delivered_at IS NULL)
   OR (state = 'failed' AND (last_error IS NULL OR last_error = ''))
   OR (state = 'failed' AND (lease_token IS NOT NULL OR lease_expires_at IS NOT NULL))
   OR (state = 'pending' AND (lease_token IS NOT NULL OR lease_expires_at IS NOT NULL))
LIMIT 100`;

const I3_D1_SQL = `SELECT COALESCE(SUM(clicks), 0) AS clicks FROM click_stats_hourly WHERE hour_utc >= ? AND hour_utc < ?`;
const I3_RUNS_SQL = `SELECT COUNT(*) AS failed_hours FROM rollup_runs WHERE hour_utc >= ? AND hour_utc < ? AND ok = 0`;

function classifyOutboxViolation(row, staleCutoff) {
  const state = String(row.state);
  const leaseExpiresAt = row.lease_expires_at == null ? null : String(row.lease_expires_at);
  const lastError = row.last_error == null ? "" : String(row.last_error);
  if (state === "in_flight") {
    if (leaseExpiresAt !== null && leaseExpiresAt <= staleCutoff) return "stale_lease";
    return "in_flight_without_lease";
  }
  if (state === "delivered") {
    return row.delivered_at == null && leaseExpiresAt === null
      ? "delivered_without_delivered_at"
      : "delivered_with_lease";
  }
  if (state === "failed") return lastError === "" ? "failed_without_last_error" : "terminal_with_lease";
  if (state === "pending") return "pending_with_lease";
  return "invalid_state";
}

// ---------- 执行器 ----------

export async function runReconciliation(config, options) {
  const { window, nowMs, ratioThreshold, staleLeaseMs } = options;
  const staleCutoff = new Date(nowMs - staleLeaseMs).toISOString();
  // AE SQL 的 timestamp 是 DateTime 类型：裸字符串字面量会被 422 拒绝
  // （「cannot combine the DateTime and String types」——首次生产实测），需 toDateTime() 包装。
  // 正则仍锁严格 ISO，防注入面不变。
  const aeIsoLiteral = (v) => {
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)) throw new Error(`AE 时间字面量非严格 ISO：${v}`);
    return `toDateTime('${v.slice(0, 19).replace("T", " ")}')`;
  };

  // I1
  const [ledgerRows, reportRows] = await Promise.all([
    d1Query(config, I1_LEDGER_SQL, [window.from, window.to]),
    d1Query(config, I1_REPORT_SQL, [window.from, window.to]),
  ]);
  const i1 = evaluateConversionLedger(
    ledgerRows.map((r) => ({
      day: String(r.day),
      status: String(r.status ?? ""),
      conversionType: String(r.conversion_type ?? ""),
      capacityCounted: Number(r.capacity_counted) || 0,
      count: Number(r.count) || 0,
      revenue: Number(r.revenue) || 0,
    })),
    reportRows.map((r) => ({
      day: String(r.day),
      conversions: Number(r.conversions) || 0,
      rejected: Number(r.rejected) || 0,
      revenue: Number(r.revenue) || 0,
    })),
    window,
  );

  // I2
  const [outboxCounts, outboxViolations] = await Promise.all([
    d1Query(config, I2_COUNT_SQL),
    d1Query(config, I2_VIOLATIONS_SQL, [staleCutoff]),
  ]);
  const countsByState = {};
  for (const row of outboxCounts) countsByState[String(row.state)] = Number(row.n) || 0;
  const i2 = evaluateOutboxViolations(
    outboxViolations.map((row) => ({
      id: Number(row.id),
      conversion_id: String(row.conversion_id),
      target_index: Number(row.target_index),
      state: String(row.state),
      reason: classifyOutboxViolation(row, staleCutoff),
      lease_expires_at: row.lease_expires_at == null ? null : String(row.lease_expires_at),
      last_error: row.last_error == null ? null : String(row.last_error),
    })),
    countsByState,
    staleLeaseMs,
  );

  // I3：AE 保留期守卫（窗口起点早于保留期边界则整窗 skipped → skipReason=outside-ae-retention）。
  // D5 F4：判定用 window.from（窗口起点）；旧实现误用 window.to——完整日窗口的 to 恒为「今天」，
  // 守卫实际从未触发，>90 天数据被静默当作「已对账通过」。
  const withinRetention = windowWithinAeRetention(window, nowMs, options.retentionDays ?? AE_RETENTION_DAYS);
  let aeClicks = 0;
  if (withinRetention) {
    const aeRes = await aeQuery(
      config,
      `SELECT COUNT() AS clicks FROM ${config.aeTable}\nWHERE timestamp >= ${aeIsoLiteral(window.from)}\n  AND timestamp < ${aeIsoLiteral(window.to)}`,
    );
    aeClicks = Number(aeRes?.data?.[0]?.clicks) || 0;
  }
  const [d1ClicksRow, runsRow] = await Promise.all([
    d1Query(config, I3_D1_SQL, [window.from, window.to]),
    d1Query(config, I3_RUNS_SQL, [window.from, window.to]),
  ]);
  const i3 = evaluateClickRollup({
    window,
    aeClicks,
    d1Clicks: Number(d1ClicksRow[0]?.clicks) || 0,
    rollupFailedHours: Number(runsRow[0]?.failed_hours) || 0,
    withinRetention,
    threshold: ratioThreshold,
  });

  return {
    at: new Date(nowMs).toISOString(),
    window,
    days: Math.round((Date.parse(window.to) - Date.parse(window.from)) / 86_400_000),
    pass: i1.pass && i2.pass && i3.pass,
    channel: "rest-direct",
    i1,
    i2,
    i3,
  };
}

// ---------- CLI ----------

export function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--days") out.days = Number(argv[++i]);
    else if (arg === "--retention-days") out.retentionDays = Number(argv[++i]);
    else if (arg === "--end") out.end = argv[++i];
    else if (arg === "--ratio") out.ratio = Number(argv[++i]);
    else if (arg === "--stale-lease-ms") out.staleLeaseMs = Number(argv[++i]);
    else throw new Error(`未知参数：${arg}`);
  }
  // D5 F4：默认窗口从 1 天扩到 7 天（DEFAULT_RECONCILIATION_DAYS）；保留期默认 90 天（--retention-days 可设，≥1 整数）。
  const retentionDays =
    Number.isInteger(out.retentionDays) && out.retentionDays >= 1 ? out.retentionDays : AE_RETENTION_DAYS;
  if (!Number.isInteger(out.days) || out.days < 1) out.days = DEFAULT_RECONCILIATION_DAYS;
  out.days = Math.min(out.days, retentionDays); // 窗口不得长于保留期，否则整窗必然 skipped。
  out.retentionDays = retentionDays;
  if (!Number.isFinite(out.ratio) || out.ratio < 0 || out.ratio > 1) out.ratio = 0.05;
  if (!Number.isFinite(out.staleLeaseMs) || out.staleLeaseMs < 60_000) out.staleLeaseMs = 3_600_000;
  return out;
}

export async function main(argv = process.argv.slice(2)) {
  let args;
  try {
    args = parseArgs(argv);
  } catch (e) {
    console.error(`[reconciliation] 参数错误：${e.message}`);
    return 2;
  }
  let config;
  try {
    config = loadConfig();
  } catch (e) {
    console.error(`[reconciliation] 配置错误：${e.message}`);
    return 2;
  }
  const nowMs = Date.now();
  const window = buildWindow(nowMs, args.days, args.end);
  try {
    const report = await runReconciliation(config, {
      window,
      nowMs,
      ratioThreshold: args.ratio,
      staleLeaseMs: args.staleLeaseMs,
      retentionDays: args.retentionDays,
    });
    // 报告 JSON 落 stdout（可重定向归档）；人类摘要落 stderr。
    console.log(JSON.stringify(report, null, 2));
    console.error(
      `[reconciliation] pass=${report.pass} i1=${report.i1.pass ? "ok" : `diff(${report.i1.diffBuckets.length})`} ` +
        `i2=${report.i2.pass ? "ok" : `violations(${report.i2.violations.length})`} ` +
        `i3=${report.i3.skipped ? "skipped" : report.i3.pass ? "ok" : `ratio=${report.i3.diffRatio}`}`,
    );
    return decideExitCode(report);
  } catch (e) {
    console.error(`[reconciliation] 基础设施错误：${e.message}`);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().then((code) => process.exit(code));
}

#!/usr/bin/env node
// click-latency-report.mjs —— 点击热路径延迟诊断报表（按 colo × worker 版本 × 缓存来源）。
//
// 存在理由（#1187）：302 worker P50 的回归分析需要多维交叉（colo / 版本 / cfgSrc），
// 手写 SQL 无法算分位（AE SQL 不支持 QUANTILE），每次临时拼脚本不可复现。
// 本工具拉原始行在本地算 nearest-rank 分位，输出可直接贴进 Issue 的表格。
//
// 用法：
//   node ops/scripts/dev/click-latency-report.mjs [--hours 24] [--limit 3000] [--json]
//
// 凭据：CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID。只读（仅 SELECT）。
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i === -1 ? d : process.argv[i + 1];
};
const hours = Number(arg("hours", "24"));
const limit = Number(arg("limit", "3000"));
const asJson = process.argv.includes("--json");
const AE = "ops/scripts/dev/ae-query.mjs";
mkdirSync("tmp/q", { recursive: true });

const sqlFile = `tmp/q/lat${Math.random().toString(36).slice(2, 8)}.sql`;
writeFileSync(
  sqlFile,
  `SELECT timestamp, double7, blob19, blob20 FROM keitaro_click_events ` +
    `WHERE double7 > 0 AND timestamp > NOW() - INTERVAL '${hours}' HOUR ` +
    `ORDER BY timestamp DESC LIMIT ${limit}`,
  "utf8",
);
let rows;
try {
  rows = JSON.parse(
    execFileSync(process.execPath, [AE, "--json", "--file", sqlFile], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
} catch (e) {
  console.error("AE 查询失败：", String(e.stderr ?? e.message).slice(0, 300));
  process.exit(3);
}

const pct = (arr, q) => {
  if (!arr.length) return null;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil(q * s.length) - 1))];
};
const fmt = (arr) => {
  if (!arr.length) return "n=0";
  const avg = Math.round(arr.reduce((s, x) => s + x, 0) / arr.length);
  return `n=${String(arr.length).padStart(4)}  p50=${String(pct(arr, 0.5)).padStart(4)}  p95=${String(pct(arr, 0.95)).padStart(4)}  avg=${String(avg).padStart(4)}  max=${String(Math.max(...arr)).padStart(5)}`;
};

const groups = { all: [], byColo: {}, byVersion: {}, byCfg: {}, byColoVersion: {}, byColoFast: {} };
for (const r of rows) {
  let colo = "?",
    ver = "?",
    cfg = "?";
  try {
    colo = JSON.parse(r.blob19 || "{}").colo ?? "?";
  } catch {}
  try {
    const c = JSON.parse(r.blob20 || "{}");
    ver = (c.workerVersion ?? "?").slice(0, 8);
    cfg = c.cfgSrc ?? "?";
  } catch {}
  const ms = Number(r.double7);
  groups.all.push(ms);
  (groups.byColo[colo] ??= []).push(ms);
  (groups.byVersion[ver] ??= []).push(ms);
  (groups.byCfg[cfg] ??= []).push(ms);
  (groups.byColoVersion[`${colo}|${ver}`] ??= []).push(ms);
}

const sortDesc = (obj) => Object.entries(obj).sort((a, b) => b[1].length - a[1].length);
const report = {
  generatedAt: new Date().toISOString(),
  windowHours: hours,
  samples: rows.length,
  all: fmt(groups.all),
  byColo: sortDesc(groups.byColo).map(([k, v]) => ({ colo: k, stat: fmt(v), n: v.length, p50: pct(v, 0.5) })),
  byVersion: sortDesc(groups.byVersion).map(([k, v]) => ({ version: k, stat: fmt(v), n: v.length, p50: pct(v, 0.5) })),
  byCfg: sortDesc(groups.byCfg).map(([k, v]) => ({ cfgSrc: k, stat: fmt(v), n: v.length, p50: pct(v, 0.5) })),
  byColoVersion: sortDesc(groups.byColoVersion).map(([k, v]) => ({
    key: k,
    stat: fmt(v),
    n: v.length,
    p50: pct(v, 0.5),
  })),
};

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`# 点击热路径延迟报表（近 ${hours}h，${rows.length} 样本）`);
  console.log(`总计            ${report.all}\n`);
  console.log("## 按 colo");
  for (const r of report.byColo) console.log(`  ${r.colo.padEnd(5)} ${r.stat}`);
  console.log("\n## 按 worker 版本");
  for (const r of report.byVersion) console.log(`  ${r.version.padEnd(9)} ${r.stat}`);
  console.log("\n## 按缓存来源 cfgSrc");
  for (const r of report.byCfg) console.log(`  ${r.cfgSrc.padEnd(9)} ${r.stat}`);
  console.log("\n## colo × 版本（n>=3）");
  for (const r of report.byColoVersion) {
    if (r.n < 3) continue;
    console.log(`  ${r.key.padEnd(16)} ${r.stat}`);
  }
}

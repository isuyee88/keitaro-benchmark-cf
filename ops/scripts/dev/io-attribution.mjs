#!/usr/bin/env node
/**
 * io-attribution.mjs —— 端点级 D1 用量与延迟取证（#974 步骤 1 / S1 读放大归因）。
 *
 * 为什么存在：S0 只有全局「D1 行读 2,634/点击」，无法回答「哪个端点在读」。
 * 服务端在 `x-d1-usage` header 与 `D1_USAGE_TOKEN` 一致时会包装 DB 绑定并回
 * `x-d1-usage: q=<查询数> r=<rows_read> w=<rows_written>`（见 src/infra/db/usage.ts）。
 *
 * 用法：
 *   ADMIN_TOKEN=<jwt> D1_USAGE_TOKEN=<secret> node ops/scripts/dev/io-attribution.mjs \
 *     [--base https://p.isuyee.com] [--runs 6] [--json out.json] [--paths a,b,c]
 *
 * 约束：
 *   - 只读：只发 GET，不写任何业务数据。
 *   - `rows_read` 是**下限**：`first()` 不返回 meta，只有 `all()/run()/batch()` 计入。
 *   - 未设置 D1_USAGE_TOKEN 时服务端不包装，脚本会明确报「未启用」而不是打印 0。
 */

import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] !== undefined ? process.argv[i + 1] : fallback;
}

const BASE = arg("base", "https://p.isuyee.com").replace(/\/$/, "");
const RUNS = Math.max(1, Number(arg("runs", "6")) || 6);
const JSON_OUT = arg("json");
const ADMIN_TOKEN = process.env.ADMIN_TOKEN ?? "";
const USAGE_TOKEN = process.env.D1_USAGE_TOKEN ?? "";

const DEFAULT_PATHS = [
  "/api/admin/campaigns?limit=50&offset=0",
  "/api/admin/offers?limit=50&offset=0",
  "/api/admin/flows?limit=50&offset=0",
  "/api/admin/landings?limit=50&offset=0",
  "/api/admin/system/status",
  "/api/admin/bootstrap",
  "/api/admin/clicks?limit=50",
];
const PATHS = arg("paths")
  ? arg("paths")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean)
  : DEFAULT_PATHS;

if (!ADMIN_TOKEN) {
  console.error("[io-attribution] 需要 ADMIN_TOKEN（管理端 JWT）。未设置则无法鉴权。");
  process.exit(2);
}
if (!USAGE_TOKEN) {
  console.error("[io-attribution] 需要 D1_USAGE_TOKEN（服务端未设置则不包装 DB，rows_read 无意义）。");
  process.exit(2);
}

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[index];
}

function parseServerTiming(header, name) {
  for (const metric of (header ?? "").match(/(?:[^",]|"(?:[^"\\]|\\.)*")+/g) ?? []) {
    const [key, ...rest] = metric.split(";");
    if (key.trim() !== name) continue;
    const dur = /dur=([\d.]+)/.exec(rest.join(";"));
    return dur ? Number(dur[1]) : null;
  }
  return null;
}

function parseUsage(header) {
  if (!header) return null;
  const q = /q=(\d+)/.exec(header);
  const r = /r=(\d+)/.exec(header);
  const w = /w=(\d+)/.exec(header);
  if (!q || !r || !w) return null;
  return { queries: Number(q[1]), rowsRead: Number(r[1]), rowsWritten: Number(w[1]) };
}

async function probe(path) {
  const worker = [];
  const wall = [];
  let usage = null;
  let status = 0;
  let bytes = 0;
  for (let i = 0; i < RUNS; i += 1) {
    const started = performance.now();
    const res = await fetch(`${BASE}${path}`, {
      headers: { authorization: `Bearer ${ADMIN_TOKEN}`, "x-d1-usage": USAGE_TOKEN },
    });
    const body = await res.arrayBuffer();
    wall.push(performance.now() - started);
    status = res.status;
    bytes = body.byteLength;
    const dur = parseServerTiming(res.headers.get("server-timing"), "total");
    if (dur !== null) worker.push(dur);
    usage = parseUsage(res.headers.get("x-d1-usage")) ?? usage;
  }
  return {
    path,
    status,
    bytes,
    runs: RUNS,
    workerP50: percentile(worker, 50),
    workerP95: percentile(worker, 95),
    wallP50: Math.round(percentile(wall, 50) ?? 0),
    wallP95: Math.round(percentile(wall, 95) ?? 0),
    usage,
  };
}

const results = [];
for (const path of PATHS) {
  try {
    const row = await probe(path);
    results.push(row);
    const usage = row.usage
      ? `q=${row.usage.queries} rowsRead=${row.usage.rowsRead} rowsWritten=${row.usage.rowsWritten}`
      : "未启用/无响应头";
    console.log(
      `${row.path}\n  status=${row.status} bytes=${row.bytes} worker p50=${row.workerP50 ?? "?"}ms p95=${row.workerP95 ?? "?"}ms wall p95=${row.wallP95}ms\n  D1: ${usage}`,
    );
  } catch (error) {
    results.push({ path, error: String(error instanceof Error ? error.message : error) });
    console.error(`${path}\n  [FAIL] ${error instanceof Error ? error.message : String(error)}`);
  }
}

if (JSON_OUT) {
  const file = resolve(process.cwd(), JSON_OUT);
  writeFileSync(
    file,
    JSON.stringify({ at: new Date().toISOString(), base: BASE, runs: RUNS, results }, null, 2),
    "utf8",
  );
  console.log(`\n[json] ${file}`);
}

const failed = results.filter((row) => row.error || row.status >= 400);
if (failed.length) {
  console.error(`\n[io-attribution] ${failed.length} 个端点失败`);
  process.exit(1);
}

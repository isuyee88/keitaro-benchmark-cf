#!/usr/bin/env node
// ae-query.mjs —— 只读查询 Cloudflare Analytics Engine（SQL API），用于性能/用量取证。
//
// 为什么要工具化：点击 P50/P95 这类回归分析要反复按时间窗、按版本、按 colo 切片；
// 手拼 curl 既慢又易泄漏 token。本脚本统一鉴权、超时、错误与结果格式化，
// 并导出 `queryAeSql(sql)` 供其它工具脚本复用（如 click-slow-report.mjs）。
//
// 用法：
//   node ops/scripts/dev/ae-query.mjs --sql "SELECT count() FROM keitaro_click_events" [--json]
//   node ops/scripts/dev/ae-query.mjs --file ops/queries/click-p50.sql [--json]
//
// 凭据：CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID（本机取 Windows User 级环境变量即可）。
// 只读：Analytics Engine SQL 仅支持 SELECT。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

export function aeCredentials(env = process.env) {
  const token = env.CLOUDFLARE_API_TOKEN;
  const account = env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) throw new Error("缺少 CLOUDFLARE_API_TOKEN 或 CLOUDFLARE_ACCOUNT_ID");
  return { token, account };
}

export function assertReadOnlySql(sql) {
  if (!sql || !sql.trim()) throw new Error("需要 --sql 或 --file");
  if (/^\s*(insert|update|delete|drop|alter|create|truncate)\b/i.test(sql.trim())) {
    throw new Error("只允许只读查询（SELECT）");
  }
}

export function extractAeRows(payload) {
  return !Array.isArray(payload) && Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload) && payload.length === 1 && Array.isArray(payload[0]?.data)
      ? payload[0].data
      : payload;
}

function parseAeText(text) {
  try {
    return JSON.parse(text);
  } catch {
    // AE SQL 可能返回 JSONL（每行一条记录）。
    return text
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  }
}

/** 只读查询 AE（SELECT）；返回行数组。抛出的 message 可直接展示（不含 token）。 */
export async function queryAeSql(sql, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const { token, account } = aeCredentials(env);
  assertReadOnlySql(sql);
  const res = await fetchImpl(`https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "text/plain" },
    body: sql,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`AE SQL HTTP ${res.status}: ${text.slice(0, 500)}`);
  let payload;
  try {
    payload = parseAeText(text);
  } catch {
    throw new Error(`无法解析响应: ${text.slice(0, 300)}`);
  }
  const rows = extractAeRows(payload);
  if (!Array.isArray(rows)) throw new Error(`响应里没有 data 数组: ${text.slice(0, 300)}`);
  return rows;
}

async function main() {
  const arg = (n, d) => {
    const i = process.argv.indexOf(`--${n}`);
    return i === -1 ? d : process.argv[i + 1];
  };
  const asJson = process.argv.includes("--json");
  if (!process.env.CLOUDFLARE_API_TOKEN || !process.env.CLOUDFLARE_ACCOUNT_ID) {
    console.error("缺少 CLOUDFLARE_API_TOKEN 或 CLOUDFLARE_ACCOUNT_ID");
    process.exit(2);
  }
  const sql = arg("file") ? readFileSync(arg("file"), "utf8") : arg("sql");
  if (!sql || !sql.trim()) {
    console.error("需要 --sql 或 --file");
    process.exit(2);
  }
  if (/^\s*(insert|update|delete|drop|alter|create|truncate)\b/i.test(sql.trim())) {
    console.error("只允许只读查询（SELECT）");
    process.exit(2);
  }
  let rows;
  try {
    rows = await queryAeSql(sql);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(3);
  }
  if (asJson) {
    console.log(JSON.stringify(rows, null, 2));
  } else {
    for (const r of rows) console.log(JSON.stringify(r));
    console.error(`[ae-query] rows=${rows.length}`);
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await main();

#!/usr/bin/env node
// ae-query.mjs —— 只读查询 Cloudflare Analytics Engine（SQL API），用于性能/用量取证。
//
// 为什么要工具化：点击 P50/P95 这类回归分析要反复按时间窗、按版本、按 colo 切片；
// 手拼 curl 既慢又易泄漏 token。本脚本统一鉴权、超时、错误与结果格式化。
//
// 用法：
//   node ops/scripts/dev/ae-query.mjs --sql "SELECT count() FROM keitaro_click_events" [--json]
//   node ops/scripts/dev/ae-query.mjs --file ops/queries/click-p50.sql [--json]
//
// 凭据：CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID（本机取 Windows User 级环境变量即可）。
// 只读：Analytics Engine SQL 仅支持 SELECT。
import { readFileSync } from "node:fs";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i === -1 ? d : process.argv[i + 1];
};
const asJson = process.argv.includes("--json");

const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!token || !account) {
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

const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/analytics_engine/sql`, {
  method: "POST",
  headers: { authorization: `Bearer ${token}`, "content-type": "text/plain" },
  body: sql,
});
const text = await res.text();
if (!res.ok) {
  console.error(`AE SQL HTTP ${res.status}: ${text.slice(0, 500)}`);
  process.exit(3);
}

let payload;
try {
  // AE SQL 可能返回：① 格式化/单行 JSON 对象（含 meta + data）；② JSONL（每行一条记录）。
  // 先整体 parse，失败再按行 parse，两者都失败才报错。
  payload = JSON.parse(text);
} catch {
  try {
    payload = text
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    console.error(`无法解析响应: ${text.slice(0, 300)}`);
    process.exit(3);
  }
}

const rows =
  !Array.isArray(payload) && Array.isArray(payload.data)
    ? payload.data
    : Array.isArray(payload) && payload.length === 1 && Array.isArray(payload[0]?.data)
      ? payload[0].data
      : payload;
if (!Array.isArray(rows)) {
  console.error(`响应里没有 data 数组: ${text.slice(0, 300)}`);
  process.exit(3);
}
if (asJson) {
  console.log(JSON.stringify(rows, null, 2));
} else {
  for (const r of rows) console.log(JSON.stringify(r));
  console.error(`[ae-query] rows=${rows.length}`);
}

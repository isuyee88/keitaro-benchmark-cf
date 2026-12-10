#!/usr/bin/env node
// d1-query.mjs —— 只读查询远端 D1（Cloudflare REST API），用于线上取证。
//
// 工具化理由：性能/数据回归分析需要反复按活动、Flow、配置切片查 D1；
// 手写 curl 易错且会把 token 打进 shell 历史。本脚本统一鉴权、只读守卫与输出格式。
//
// 用法：
//   node ops/scripts/dev/d1-query.mjs --db keitaro-benchmark-db --sql "SELECT 1"
//   node ops/scripts/dev/d1-query.mjs --db <uuid> --file tmp/q.sql [--json]
//
// 凭据：CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID（本机取 Windows User 级环境变量）。
// 只读：仅允许 SELECT / PRAGMA / EXPLAIN / WITH。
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
const db = arg("db");
const sql = arg("file") ? readFileSync(arg("file"), "utf8") : arg("sql");
if (!db || !sql?.trim()) {
  console.error("需要 --db 与 --sql/--file");
  process.exit(2);
}
if (!/^\s*(select|pragma|explain|with)\b/i.test(sql.trim())) {
  console.error("只读守卫：仅允许 SELECT / PRAGMA / EXPLAIN / WITH");
  process.exit(2);
}

async function api(path, init = {}) {
  const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status} 非 JSON: ${text.slice(0, 300)}`);
  }
  if (!res.ok || body.success === false) {
    const msg = (body.errors ?? []).map((e) => `${e.code}:${e.message}`).join("; ") || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return body;
}

// db 参数可以是库名或 uuid；库名先解析成 uuid
let dbId = db;
if (!/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(db)) {
  const list = await api(`/d1/database?per_page=100`);
  const hit = (list.result ?? []).find((d) => d.name === db);
  if (!hit) {
    console.error(`找不到数据库 ${db}`);
    process.exit(3);
  }
  dbId = hit.uuid;
}

const body = await api(`/d1/database/${dbId}/query`, { method: "POST", body: JSON.stringify({ sql }) });
const first = Array.isArray(body.result) ? body.result[0] : body.result;
const rows = first?.results ?? [];
if (asJson) console.log(JSON.stringify(rows, null, 2));
else {
  for (const r of rows) console.log(JSON.stringify(r));
  if (first?.meta) console.error(`[d1] rows_read=${first.meta.rows_read} rows_written=${first.meta.rows_written}`);
  console.error(`[d1-query] rows=${rows.length}`);
}

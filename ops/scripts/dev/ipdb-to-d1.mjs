#!/usr/bin/env node
// ipdb-to-d1.mjs —— 存量回填：把当前 KV 代际的 IP 分桶索引一次性灌进 D1 `ip_index_buckets`。
//
// 背景：IP 索引读取迁移到 D1 读复制后，新代际由 rebuildIpReputationIndex 双写；但已存在的
// 旧代际需要一次性回填（首次部署时）。本脚本只读 KV → 写 D1，幂等（ON CONFLICT DO NOTHING）。
//
// 用法：
//   node ops/scripts/dev/ipdb-to-d1.mjs                 # 代际取 KV ipdb:idx:gen
//   node ops/scripts/dev/ipdb-to-d1.mjs --gen <generation>
//   node ops/scripts/dev/ipdb-to-d1.mjs --ns <kv-namespace-id> --db <d1-name|uuid>
//
// 凭据：CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID（Windows User 级）。
// 只处理 v4/v6 桶键（ASN/meta 不落 D1，读侧 ASN 走 Flagship/KV）。
// 注意：生产大桶（如 v4:52 约 1,600 条）payload 超过 D1 单条 SQL 语句长度上限；实际回填改用
// 参数化 INSERT（短 SQL + params 承载 payload），避免 `SQLITE_TOOBIG: statement too long`。
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i === -1 ? d : process.argv[i + 1];
};

export function escapeSqlLiteral(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

export const BUCKET_INSERT_SQL =
  "INSERT INTO ip_index_buckets (generation, family, bucket, payload) VALUES (?, ?, ?, ?) ON CONFLICT(generation, family, bucket) DO NOTHING";

/**
 * 收集一个代际的所有 v4/v6 桶（参数化回填用；payload 作为绑定参数避免 SQL 语句超长）。
 * 纯函数（注入列表/取值器），便于测试复用。
 */
export async function collectBucketRows({ generation, listKeys, kvGet }) {
  const rows = [];
  let buckets = 0;
  for (const family of ["v4", "v6"]) {
    const prefix = `ipdb:idx:${generation}:${family}:`;
    const keys = await listKeys(prefix);
    for (const key of keys) {
      const bucket = key.slice(prefix.length);
      if (!bucket || bucket.includes(":")) continue;
      const value = await kvGet(key);
      if (value === null) continue;
      rows.push({ generation, family, bucket, payload: value });
      buckets += 1;
    }
  }
  return { rows, buckets };
}

/** 兼容/诊断：把桶转成字面量 SQL（仅适合小桶；生产回填请用 collectBucketRows）。 */
export async function collectBucketSqls(input) {
  const { rows, buckets } = await collectBucketRows(input);
  const sqls = rows.map(
    ({ generation, family, bucket, payload }) =>
      `INSERT INTO ip_index_buckets (generation, family, bucket, payload) VALUES (${escapeSqlLiteral(generation)}, ${escapeSqlLiteral(family)}, ${escapeSqlLiteral(bucket)}, ${escapeSqlLiteral(payload)}) ON CONFLICT(generation, family, bucket) DO NOTHING;`,
  );
  return { sqls, buckets };
}

async function kvList(ns, token, account, prefix, cursor) {
  const q = new URLSearchParams({ prefix, limit: "1000" });
  if (cursor) q.set("cursor", cursor);
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}/storage/kv/namespaces/${ns}/keys?${q}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  const body = await res.json();
  if (!res.ok || body.success === false) {
    throw new Error(`KV list failed: ${res.status} ${(body.errors ?? []).map((e) => e.message).join("; ")}`);
  }
  return body;
}

async function kvGet(ns, token, account, key) {
  const res = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${account}/storage/kv/namespaces/${ns}/values/${encodeURIComponent(key)}`,
    { headers: { authorization: `Bearer ${token}` } },
  );
  if (res.status === 200) return await res.text();
  if (res.status === 404) return null;
  throw new Error(`KV get ${key} failed: HTTP ${res.status}`);
}

async function listAllKeys(ns, token, account, prefix) {
  const out = [];
  let cursor;
  for (;;) {
    const page = await kvList(ns, token, account, prefix, cursor);
    const keys = (page.result ?? []).map((k) => k.name).filter((n) => n && n.startsWith(prefix));
    out.push(...keys);
    cursor = page.result_info?.cursor ?? null;
    if (!cursor) break;
  }
  return out;
}

async function main() {
  const ns = arg("ns", "6be399cf7b0944ce9304b74a346cf64c");
  const dbArg = arg("db", "keitaro-benchmark-db");
  const token = process.env.CLOUDFLARE_API_TOKEN;
  const account = process.env.CLOUDFLARE_ACCOUNT_ID;
  if (!token || !account) {
    console.error("缺少 CLOUDFLARE_API_TOKEN 或 CLOUDFLARE_ACCOUNT_ID");
    process.exit(2);
  }

  const generationArg = arg("gen");
  let generation = generationArg;
  if (!generation) generation = await kvGet(ns, token, account, "ipdb:idx:gen");
  if (!generation) {
    console.error("无法解析代际（KV ipdb:idx:gen 缺失）");
    process.exit(3);
  }

  const { rows, buckets } = await collectBucketRows({
    generation,
    listKeys: (prefix) => listAllKeys(ns, token, account, prefix),
    kvGet: (key) => kvGet(ns, token, account, key),
  });
  if (buckets === 0) {
    console.log(`[ipdb-to-d1] no buckets for generation ${generation}`);
    return;
  }

  let dbId = dbArg;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(dbArg)) {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database?per_page=100`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const body = await res.json();
    const hit = (body.result ?? []).find((d) => d.name === dbArg);
    if (!hit) throw new Error(`找不到 D1 数据库 ${dbArg}`);
    dbId = hit.uuid;
  }

  let written = 0;
  let next = 0;
  const CONCURRENCY = 8;
  const writeRow = async (row) => {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/d1/database/${dbId}/query`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({
        sql: BUCKET_INSERT_SQL,
        params: [row.generation, row.family, row.bucket, row.payload],
      }),
    });
    const body = await res.json();
    if (!res.ok || body.success === false) {
      throw new Error(
        `D1 execute failed (${row.generation}/${row.family}:${row.bucket}): ${res.status} ${(body.errors ?? []).map((e) => e.message).join("; ")}`,
      );
    }
    const meta = (Array.isArray(body.result) ? body.result[0] : body.result) ?? {};
    written += Number(meta.meta?.rows_written ?? 0);
  };
  const worker = async () => {
    for (;;) {
      const i = next;
      next += 1;
      if (i >= rows.length) return;
      await writeRow(rows[i]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, rows.length) }, () => worker()));
  console.log(`[ipdb-to-d1] generation=${generation} buckets=${buckets} written_rows=${written}`);
}

// 直接运行（非被测试 import）时执行 main。
const isMain = Boolean(process.argv[1]) && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((e) => {
    console.error(`[ipdb-to-d1] fatal: ${e.message}`);
    process.exitCode = 2;
  });
}

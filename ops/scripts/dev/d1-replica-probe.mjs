#!/usr/bin/env node
// d1-replica-probe.mjs —— D1 读复制配置与连通性探针（IP 信誉热路径优化）。
//
// 目的：上线依赖 D1 读复制的 IPDB 桶读取（CLICK_IPDB_READ_MODE=flat|d1）前预检——确认：
//   1) 目标 D1 数据库 `read_replication.mode === "auto"`（副本自动创建的前提）；
//   2) 数据库可查询（SELECT 1 往返成功）；
//   3) 输出往返延迟供参考。
//
// 局限（诚实标注）：本脚本从运行它的机器经 Cloudflare REST 到 D1 主库测量，
// **不代表各 colo 边缘的副本读延迟**。Workers 内 `hotPathSession("replica")`（first-unconstrained）
// 的就近副本读速度必须在上线后由 AE 的 performance.cache.ipdb 命中/回源口径（或一个 Worker 边缘
// 探针端点）验证。
//
// 用法：
//   node ops/scripts/dev/d1-replica-probe.mjs [--db <name|uuid>] [--samples N]
// 凭据：CLOUDFLARE_API_TOKEN + CLOUDFLARE_ACCOUNT_ID（Windows User 级）。

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i === -1 ? d : process.argv[i + 1];
};
const dbArg = arg("db", "keitaro-benchmark-db");
const samples = Math.min(30, Math.max(1, Number(arg("samples", 10)) || 10));
const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!token || !account) {
  console.error("缺少 CLOUDFLARE_API_TOKEN 或 CLOUDFLARE_ACCOUNT_ID");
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

async function resolveDbId() {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(dbArg)) return dbArg;
  const list = await api(`/d1/database?per_page=100`);
  const hit = (list.result ?? []).find((d) => d.name === dbArg);
  if (!hit) throw new Error(`找不到 D1 数据库 ${dbArg}`);
  return hit.uuid;
}

async function main() {
  const dbId = await resolveDbId();
  const detail = (await api(`/d1/database/${dbId}`)).result ?? {};
  const mode = detail.read_replication?.mode ?? "unknown";
  console.log(
    `[probe] db=${detail.name ?? dbArg} uuid=${dbId} running_in_region=${detail.running_in_region ?? "?"} read_replication.mode=${mode}`,
  );

  const times = [];
  for (let i = 0; i < samples; i++) {
    const t0 = Date.now();
    await api(`/d1/database/${dbId}/query`, { method: "POST", body: JSON.stringify({ sql: "SELECT 1" }) });
    times.push(Date.now() - t0);
  }
  times.sort((a, b) => a - b);
  const p50 = times[Math.floor(times.length / 2)];

  const replicaConfigOk = mode === "auto";
  console.log(`[probe] SELECT 1 ×${samples}: p50=${p50}ms min=${times[0]}ms max=${times[times.length - 1]}ms`);
  console.log(`[probe] replicaConfigOk=${replicaConfigOk}`);

  if (!replicaConfigOk) {
    console.error(
      `[probe] FAIL: read_replication.mode=${mode}（需要 auto 才有多区域只读副本）。不可切 CLICK_IPDB_READ_MODE=d1。`,
    );
    process.exitCode = 1;
    return;
  }
  console.log(
    `[probe] Checklist：\n` +
      `  1. 本机延迟为单点主库往返（含 API 开销），不代表 colo 边缘副本读；\n` +
      `  2. 确认 0084 迁移已应用（ip_index_buckets 表存在）且旧代际已回填（ops/scripts/dev/ipdb-to-d1.mjs）；\n` +
      `  3. 上线后读 AE 的 performance.cache.ipdb 口径，确认冷桶不再回 KV 中心；\n` +
      `  4. 确认后用 CLICK_IPDB_READ_MODE=d1（或保留 flat 主路回退 D1）切换，保留 kv 作一键回退。`,
  );
}

main().catch((e) => {
  console.error(`[probe] fatal: ${e.message}`);
  process.exitCode = 2;
});

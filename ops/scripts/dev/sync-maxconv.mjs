// sync-maxconv.mjs —— 从 MaxConv Public API 拉取 traffic-source / affiliate-network，同步进本平台 D1。
// 用途：把 MaxConv Master 里的内置联盟与流量源（含归档）落库为 sources / networks 两条对象线。
//
// 用法：
//   node ops/scripts/dev/sync-maxconv.mjs local      # 写本地 dev D1（wrangler d1 execute --local）
//   node ops/scripts/dev/sync-maxconv.mjs sql        # 生成远程 INSERT 语句 .sql（经人审阅后手动 apply --remote）
//
// 依赖本机环境变量（不落盘 secret）：
//   MACONV_HERMES             MaxConv API key（X-Api-Key）
//   MAXCONV_WORKSPACE_ID      Master workspace id
//
// 设计说明：
// - 只拉主 workspace（私有）资源；Public workspace 为空（实测 count=0）。
// - 范围 = 全量（含 status=archived），status 按 MaxConv 原样映射 → 本平台 status enum。
// - id 复用 MaxConv 资源 id（uuid），幂等：以 MaxConv id 为 PK，ON CONFLICT DO UPDATE 刷新字段。
// - 上游字段映射到本仓 schema（见下面 MAP 表）；本仓不存的字段丢弃，不阻塞同步。

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";

const BASE = "https://papi.maxconv.com/v1";
const KEY = process.env.MACONV_HERMES;
const WS = process.env.MAXCONV_WORKSPACE_ID;
if (!KEY) {
  console.error("[sync] 缺 MACONV_HERMES 环境变量，无法调 MaxConv API。");
  process.exit(2);
}
if (!WS) {
  console.error("[sync] 缺 MAXCONV_WORKSPACE_ID 环境变量。");
  process.exit(2);
}

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const WRANGLER = resolve(ROOT, "node_modules/.bin/wrangler.cmd");
const D1 = "keitaro-benchmark-db";

async function fetchAll(collection) {
  const out = [];
  let page = 1;
  const pageSize = 100;
  let totalPages = Infinity;
  while (page <= totalPages) {
    const url = `${BASE}/${collection}?page=${page}&page_size=${pageSize}&workspace_ids=${WS}`;
    const res = await fetch(url, { headers: { "X-Api-Key": KEY } });
    if (res.status !== 200) throw new Error(`GET ${collection} page ${page} -> HTTP ${res.status}: ${await res.text()}`);
    const json = await res.json();
    const data = json.data;
    totalPages = data.pagination?.total_page ?? 0;
    out.push(...(data.list ?? []));
    page += 1;
  }
  return out;
}

// —— 上游字段 → 本仓列 映射 ——
// sources（源本 schema：name/type/api_config/template/traffic_loss/s2s_postback）
function mapSource(ts) {
  const rows = [];
  const tok = ts.token || {};
  for (const key of ["cost", "src_clid", "t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10"]) {
    const t = tok[key];
    if (t && typeof t === "object" && t.param) rows.push({ name: key, value: t.param });
  }
  return {
    id: ts.id,
    name: ts.name,
    type: "manual", // 上游无 type 概念默认 manual；api 型凭据本仓不存明文，统一 manual
    api_config: rows.length ? JSON.stringify(rows) : null,
    template: ts.name, // 无 template 域，用 name 兜底便于肉眼对应
    traffic_loss: ts.traffic_loss_pct ?? 0,
    s2s_postback: ts.send_conv?.postback?.url ? pickUrl(ts.send_conv.postback) : null,
    status: ts.status === "archived" ? "archived" : "active",
  };
}
function pickUrl(pb) {
  // send_conv.postback 可能是 {"url": "..."} 或 {"urls": [...]}；取首个
  if (typeof pb.url === "string" && pb.url) return pb.url;
  if (Array.isArray(pb.urls) && pb.urls.length) return pb.urls[0];
  return null;
}

// networks（源本 schema：name/status/notes/template/offer_parameters/postback_url）
function mapNetwork(n) {
  return {
    id: n.id,
    name: n.name,
    status: n.status === "archived" ? "archived" : "active",
    notes: n.postback_holder && Object.keys(n.postback_holder).length ? JSON.stringify(n.postback_holder) : null,
    template: n.prefer_method || null,
    offer_parameters: n.auto_clickid && n.auto_clickid.enable ? JSON.stringify([{ name: n.auto_clickid.clid_param || "", value: n.auto_clickid.suffix || "" }]) : null,
    postback_url: n.prefer_domain && /^https?:\/\//i.test(n.prefer_domain) ? n.prefer_domain : null,
  };
}

function buildInserts(rows, entity) {
  const cols = { sources: ["name", "status", "type", "api_config", "template", "traffic_loss", "s2s_postback"],
                 networks: ["name", "status", "notes", "template", "offer_parameters", "postback_url"] }[entity];
  const stmts = [];
  for (const r of rows) {
    const vals = cols.map((c) => r[c] ?? null);
    // UPSERT：id 冲突时刷新 status/traffic_loss 等（幂等 + 纠正历史默认值）
    stmts.push(
      `INSERT INTO ${entity} (id, ${cols.join(", ")})
       VALUES ('${r.id}', ${vals
        .map((v) => (v === null ? "NULL" : `'${String(v).replace(/'/g, "''")}'`))
        .join(", ")})
       ON CONFLICT(id) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(", ")};`
    );
  }
  return stmts;
}

const mode = process.argv[2] ?? "local";
const sources = await fetchAll("traffic-source");
const networks = await fetchAll("affiliate-network");
console.log(`[sync] pulled ${sources.length} sources, ${networks.length} networks (Master ws)`);

const activeSrc = sources.filter((s) => s.status !== "archived").length;
const activeNet = networks.filter((n) => n.status !== "archived").length;
console.log(`[sync] active=${activeSrc} sources / ${activeNet} networks; archived=${sources.length - activeSrc} / ${networks.length - activeNet}`);

const mappedSources = sources.map(mapSource);
const mappedNetworks = networks.map(mapNetwork);
const sql = [];
for (const s of mappedSources) sql.push(...buildInserts([s], "sources"));
for (const n of mappedNetworks) sql.push(...buildInserts([n], "networks"));

if (mode === "sql") {
  const outDir = resolve(ROOT, "tmp");
  mkdirSync(outDir, { recursive: true });
  const file = resolve(outDir, "maxconv-import.sql");
  writeFileSync(file, sql.join("\n"), "utf8");
  console.log(`[sync] wrote ${sql.length} INSERT statements -> ${file}`);
  console.log("[sync] 远程 apply 请先人工审阅：wrangler d1 execute --remote --file …  (破坏性，先 dry-run)");
  process.exit(0);
}

// local：分小批执行（避免单条命令行过长），经临时 SQL 文件落 wrangler d1 execute --local
const tmp = resolve(ROOT, "tmp", "maxconv-import-local.sql");
mkdirSync(resolve(ROOT, "tmp"), { recursive: true });
const BATCH = 40;
for (let i = 0; i < sql.length; i += BATCH) {
  const chunk = sql.slice(i, i + BATCH).join("\n");
  writeFileSync(tmp, chunk, "utf8");
  // Windows：wrangler.cmd 需 shell:true
  execFileSync(WRANGLER, ["d1", "execute", D1, "--local", "--file", tmp], { encoding: "utf8", shell: true, stdio: "pipe" });
}
console.log(`[sync] local apply done (${sql.length} stmts). 复核：wrangler d1 execute ${D1} --local --command "SELECT status, COUNT(*) FROM sources GROUP BY status"`);
// sync-maxconv.mjs —— 从 MaxConv Public API 拉取 traffic-source / affiliate-network，同步进本平台 D1，
// 并把两者的参数模板去重推导成模板库（Settings → Templates）。
// 用途：把 MaxConv Master 里的内置联盟与流量源（含归档）落库为 sources / networks 两条对象线，
//       同时把每个对象的 token/postback 参数结构归并成可复用的模板条目。
//
// 用法：
//   node ops/scripts/dev/sync-maxconv.mjs local      # 写本地 dev D1（wrangler d1 execute --local）
//   node ops/scripts/dev/sync-maxconv.mjs sql        # 生成远程 INSERT 语句 .sql（经人审阅后手动 apply --remote）
//   node ops/scripts/dev/sync-maxconv.mjs templates  # 只重算模板库：写本地 + 生成 tmp/maxconv-templates.sql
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
// - 模板库：MaxConv 没有模板 API（实测 /template、/dictionary 均无），模板只能从已同步记录推导。
//   推导口径 = 按 token 槽位（cost/src_clid/t1..t10）/ postback 字段的完整结构做签名分组，
//   组内取首条记录名，重名追加 " (2)"；空记录（token 全空、postback_holder 空且 auto_clickid 未启用）不入库。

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
    if (res.status !== 200)
      throw new Error(`GET ${collection} page ${page} -> HTTP ${res.status}: ${await res.text()}`);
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
// template 存模板库 id（不是上游记录名）：模板库由这些记录推导而来，id 才是可下拉引用的一等键。
function mapSource(ts, templateId) {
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
    template: templateId,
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
// template 同样存模板库 id：上游 prefer_method（s2s/script）是投递方式，不是模板引用。
function mapNetwork(n, templateId) {
  return {
    id: n.id,
    name: n.name,
    status: n.status === "archived" ? "archived" : "active",
    notes: n.postback_holder && Object.keys(n.postback_holder).length ? JSON.stringify(n.postback_holder) : null,
    template: templateId,
    offer_parameters:
      n.auto_clickid && n.auto_clickid.enable
        ? JSON.stringify([{ name: n.auto_clickid.clid_param || "", value: n.auto_clickid.suffix || "" }])
        : null,
    postback_url: n.prefer_domain && /^https?:\/\//i.test(n.prefer_domain) ? n.prefer_domain : null,
  };
}

function buildInserts(rows, entity) {
  const cols = {
    sources: ["name", "status", "type", "api_config", "template", "traffic_loss", "s2s_postback"],
    networks: ["name", "status", "notes", "template", "offer_parameters", "postback_url"],
  }[entity];
  const stmts = [];
  for (const r of rows) {
    const vals = cols.map((c) => r[c] ?? null);
    // UPSERT：id 冲突时刷新 status/traffic_loss 等（幂等 + 纠正历史默认值）
    stmts.push(
      `INSERT INTO ${entity} (id, ${cols.join(", ")})
       VALUES ('${r.id}', ${vals.map((v) => (v === null ? "NULL" : `'${String(v).replace(/'/g, "''")}'`)).join(", ")})
       ON CONFLICT(id) DO UPDATE SET ${cols.map((c) => `${c} = excluded.${c}`).join(", ")};`,
    );
  }
  return stmts;
}

// —— 模板库推导：从已同步记录归并出可复用模板（上游无模板 API）——
const SLOT_KEYS = ["cost", "src_clid", ...Array.from({ length: 20 }, (_, i) => `t${i + 1}`)];
const HOLDER_KEYS = ["clid", "payout", "currency", "txid", "event", "status", "uri"];

/** 记录名清洗成模板名：去协议/路径；空名兜底 Unnamed。 */
function cleanName(raw) {
  let n = String(raw || "")
    .trim()
    .replace(/^https?:\/\//i, "");
  n = n.replace(/\/+$/, "");
  const slash = n.indexOf("/");
  if (slash >= 0) n = n.slice(0, slash);
  return (n || "Unnamed").slice(0, 100);
}

/** 模板 id：小写 slug，最长 64；重名由调用方加序号。 */
function slugId(name) {
  const s = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 56);
  return s || "template";
}

/** 截断到 schema 上限，避免一条超长上游字段让整页设置回落默认值。 */
function clamp(v, max) {
  const s = v == null ? "" : String(v);
  return s.length > max ? s.slice(0, max) : s;
}

/**
 * 唯一化：重名追加 " (2)" / " (3)"…，id 同步加 -2/-3 后缀，二者都保证组内唯一。
 * 上游存在同名不同结构的记录（如两个 PPCmate、三个 impact.com），直接合并会丢结构。
 */
function uniquify(name, taken) {
  let out = name;
  let n = 2;
  while (taken.has(out)) out = `${name} (${n++})`.slice(0, 100);
  taken.add(out);
  return out;
}

/** 源模板：token 槽位（只收带 param 的真实槽位，跳过 [] 与裸 {enable}）。 */
function sourceSlots(ts) {
  const out = [];
  for (const key of SLOT_KEYS) {
    const t = ts.token?.[key];
    if (!t || typeof t !== "object" || Array.isArray(t) || !t.param) continue;
    out.push({
      key,
      parameter: clamp(t.param, 100),
      placeholder: clamp(t.holder, 200),
      label: clamp(t.name, 100),
      role: t.role ? clamp(t.role, 50) : null,
      enabled: t.enable !== false,
    });
  }
  return out;
}

function deriveSourceTemplates(sources) {
  const groups = new Map();
  for (const ts of sources) {
    const slots = sourceSlots(ts);
    if (!slots.length) continue;
    const sig = JSON.stringify(slots);
    if (!groups.has(sig)) groups.set(sig, { slots, members: [], tokenStrings: [], modes: [] });
    const g = groups.get(sig);
    g.members.push(ts);
    if (ts.token_str && !g.tokenStrings.includes(ts.token_str)) g.tokenStrings.push(ts.token_str);
    if (ts.trans_mode_ads2camp && !g.modes.includes(ts.trans_mode_ads2camp)) g.modes.push(ts.trans_mode_ads2camp);
  }
  const names = new Set();
  const ids = new Set();
  const out = [];
  /** 记录 id → 模板 id：写回 sources.template，让对象行能引用模板库条目。 */
  const byId = new Map();
  for (const g of groups.values()) {
    const base = cleanName(g.members[0].name);
    const name = uniquify(base, names);
    let id = slugId(name);
    let k = 2;
    while (ids.has(id)) id = `${slugId(base)}-${k++}`.slice(0, 64);
    ids.add(id);
    for (const m of g.members) byId.set(m.id, id);
    out.push({
      id,
      name,
      // 组内只保留唯一值；多值说明同结构下 token_str 有差异，交由人工确认，不擅自合并。
      transMode: g.modes.length === 1 ? g.modes[0] : g.modes.length ? g.modes.join(",") : null,
      tokenString: g.tokenStrings[0] ?? null,
      slots: g.slots,
      basedOn: g.members.map((m) => m.name),
    });
  }
  return { list: out, byId };
}

function deriveNetworkTemplates(networks) {
  const groups = new Map();
  for (const n of networks) {
    const ac = n.auto_clickid || {};
    const holder = {};
    for (const k of HOLDER_KEYS)
      holder[k] =
        typeof n.postback_holder?.[k] === "string" && n.postback_holder[k] !== "" ? n.postback_holder[k] : null;
    const meaningful = Object.values(holder).some(Boolean) || ac.enable === true;
    if (!meaningful) continue; // 空配置（仅占位名）不入库，否则会产出十几个无意义同名模板
    const payload = {
      preferMethod: n.prefer_method ?? null,
      autoClickId: { enable: ac.enable === true, suffix: ac.suffix ?? "", clidParam: ac.clid_param ?? "" },
      postbackHolder: holder,
    };
    // 签名不含 prefer_domain：同一联盟常换回传域名，带上会让结构相同的记录被拆成多份。
    const sig = JSON.stringify(payload);
    if (!groups.has(sig)) groups.set(sig, { payload, members: [] });
    groups.get(sig).members.push(n);
  }
  const names = new Set();
  const ids = new Set();
  const out = [];
  /** 记录 id → 模板 id（写回 networks.template）。 */
  const byId = new Map();
  for (const g of groups.values()) {
    const base = cleanName(g.members[0].name);
    const name = uniquify(base, names);
    let id = slugId(name);
    let k = 2;
    while (ids.has(id)) id = `${slugId(base)}-${k++}`.slice(0, 64);
    ids.add(id);
    for (const m of g.members) byId.set(m.id, id);
    out.push({ id, name, ...g.payload, basedOn: g.members.map((m) => m.name) });
  }
  return { list: out, byId };
}

/** templates 模式：写入 app_settings('templates')，同时生成远程 SQL 供人工审阅。 */
function templatesSql(payload) {
  const json = JSON.stringify(payload).replace(/'/g, "''");
  return `INSERT INTO app_settings (key, value) VALUES ('templates', '${json}')
ON CONFLICT(key) DO UPDATE SET value = excluded.value,
  updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now');`;
}

const mode = process.argv[2] ?? "local";
const sources = await fetchAll("traffic-source");
const networks = await fetchAll("affiliate-network");
console.log(`[sync] pulled ${sources.length} sources, ${networks.length} networks (Master ws)`);

const activeSrc = sources.filter((s) => s.status !== "archived").length;
const activeNet = networks.filter((n) => n.status !== "archived").length;
console.log(
  `[sync] active=${activeSrc} sources / ${activeNet} networks; archived=${sources.length - activeSrc} / ${networks.length - activeNet}`,
);

// 模板先推导：记录行要写回模板 id，必须先生成 byId 映射。
const srcTpl = deriveSourceTemplates(sources);
const netTpl = deriveNetworkTemplates(networks);
const mappedSources = sources.map((s) => mapSource(s, srcTpl.byId.get(s.id) ?? null));
const mappedNetworks = networks.map((n) => mapNetwork(n, netTpl.byId.get(n.id) ?? null));
const sql = [];
for (const s of mappedSources) sql.push(...buildInserts([s], "sources"));
for (const n of mappedNetworks) sql.push(...buildInserts([n], "networks"));

if (mode === "templates") {
  const payload = { sources: srcTpl.list, networks: netTpl.list };
  const outDir = resolve(ROOT, "tmp");
  mkdirSync(outDir, { recursive: true });
  const sqlFile = resolve(outDir, "maxconv-templates.sql");
  const stmt = templatesSql(payload);
  writeFileSync(sqlFile, stmt + "\n", "utf8");
  console.log(
    `[sync] derived ${payload.sources.length} source templates / ${payload.networks.length} network templates -> ${sqlFile}`,
  );

  const tmpLocal = resolve(outDir, "maxconv-templates-local.sql");
  writeFileSync(tmpLocal, stmt, "utf8");
  execFileSync(WRANGLER, ["d1", "execute", D1, "--local", "--file", tmpLocal], {
    encoding: "utf8",
    shell: true,
    stdio: "pipe",
  });
  console.log(
    "[sync] 已写入本地 D1 app_settings('templates')。远程 apply 请先人工审阅 SQL 并 dry-run，禁止自动 --remote。",
  );
  process.exit(0);
}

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
  execFileSync(WRANGLER, ["d1", "execute", D1, "--local", "--file", tmp], {
    encoding: "utf8",
    shell: true,
    stdio: "pipe",
  });
}
console.log(
  `[sync] local apply done (${sql.length} stmts). 复核：wrangler d1 execute ${D1} --local --command "SELECT status, COUNT(*) FROM sources GROUP BY status"`,
);

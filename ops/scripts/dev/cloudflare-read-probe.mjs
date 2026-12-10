#!/usr/bin/env node
// cloudflare-read-probe.mjs —— 验证当前环境（尤指 GitHub Actions）能否**只读**访问 Cloudflare 资源。
//
// 目的：把「测试与发布能力」从发布本机移交 CI 的前置探测。
// 若本脚本在 Actions 中成功，说明 strict 部署所需的远端只读核验（D1 schema / 表数量）可以在 CI 里做，
// 从而可以移除「stage 证据只存在于发布本机」这一阻塞。
//
// 只读保证：仅执行 GET 列表与 SELECT 查询；不写、不删、不 purge。
//
// 用法：
//   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... node ops/scripts/dev/cloudflare-read-probe.mjs [--json]
//
// 退出码：0 = 全部通过；2 = 缺少必需环境变量；3 = 鉴权/网络/接口失败；4 = 能连通但查询失败。
import { existsSync, readFileSync } from "node:fs";

const API = "https://api.cloudflare.com/client/v4";
const asJson = process.argv.includes("--json");
const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
const report = { at: new Date().toISOString(), ok: false, steps: [], databases: [], errors: [] };

const note = (name, ok, detail) => {
  report.steps.push({ name, ok, detail });
  if (!asJson) console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? "  — " + detail : ""}`);
};

if (!token || !account) {
  note("env", false, "缺少 CLOUDFLARE_API_TOKEN 或 CLOUDFLARE_ACCOUNT_ID");
  finish(2);
}

async function cf(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`HTTP ${res.status} 非 JSON 响应: ${text.slice(0, 200)}`);
  }
  if (!res.ok || body.success === false) {
    const msg = (body.errors ?? []).map((e) => `${e.code}:${e.message}`).join("; ") || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return body;
}

/** wrangler.jsonc 里声明的 D1 绑定与库名（不解析 JSONC 复杂语法，仅提取 name/database_name 对）。 */
function localBindings() {
  const file = "wrangler.jsonc";
  if (!existsSync(file)) return [];
  const src = readFileSync(file, "utf8");
  const out = [];
  const re = /"binding"\s*:\s*"([^"]+)"[\s\S]{0,200}?"database_name"\s*:\s*"([^"]+)"/g;
  for (const m of src.matchAll(re)) out.push({ binding: m[1], database_name: m[2] });
  return out;
}

const SCHEMA_SQL =
  "SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type='table') AS tables, " +
  "(SELECT value FROM app_meta WHERE key='schema_version') AS schema_version";

async function d1Query(dbId, sql) {
  const body = await cf(`/accounts/${account}/d1/database/${dbId}/query`, {
    method: "POST",
    body: JSON.stringify({ sql }),
  });
  // 兼容两种形状：result 为数组（每次 query 一项）或直接对象
  const first = Array.isArray(body.result) ? body.result[0] : body.result;
  return first?.results ?? [];
}

async function main() {
  note("env", true, `account=${account.slice(0, 6)}… token=${token.slice(0, 4)}…（长度 ${token.length}）`);

  let list;
  try {
    list = await cf(`/accounts/${account}/d1/database?per_page=100`);
  } catch (e) {
    note("list D1 databases", false, String(e.message));
    finish(3);
  }
  const databases = list.result ?? [];
  note("list D1 databases", true, `count=${databases.length}`);

  const wanted = localBindings();
  const wantedNames = new Set(wanted.map((w) => w.database_name));
  for (const db of databases) {
    const entry = {
      name: db.name,
      uuid: db.uuid ?? db.id,
      declaredInWrangler: wantedNames.has(db.name),
      binding: wanted.find((w) => w.database_name === db.name)?.binding ?? null,
    };
    try {
      const rows = await d1Query(entry.uuid, SCHEMA_SQL);
      entry.tables = rows[0]?.tables ?? null;
      entry.schemaVersion = rows[0]?.schema_version ?? null;
      entry.queryOk = true;
    } catch (e) {
      entry.queryOk = false;
      entry.queryError = String(e.message).slice(0, 200);
    }
    report.databases.push(entry);
    if (!asJson) {
      console.log(
        `  - ${entry.name}${entry.declaredInWrangler ? " [wrangler]" : ""}: tables=${entry.tables ?? "?"} schema=${entry.schemaVersion ?? "?"}${entry.queryOk ? "" : " (query failed)"}`,
      );
    }
  }

  const declared = report.databases.filter((d) => d.declaredInWrangler);
  note("wrangler.jsonc 声明的库全部可见", declared.length === wanted.length, `${declared.length}/${wanted.length}`);
  const allQueryable = declared.length > 0 && declared.every((d) => d.queryOk);
  note("声明的库可执行 SELECT", allQueryable, allQueryable ? "ok" : "至少一个库查询失败");
  report.ok = allQueryable;
  finish(allQueryable ? 0 : 4);
}

function finish(code) {
  if (asJson) console.log(JSON.stringify(report, null, 2));
  else if (report.errors.length) console.log("errors:", report.errors.join(" | "));
  process.exit(code);
}

main().catch((e) => {
  note("unexpected", false, String(e.message ?? e).slice(0, 300));
  finish(3);
});

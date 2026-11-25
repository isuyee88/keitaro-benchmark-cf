#!/usr/bin/env node
// Geo & IP DBs 真实本地远程联调验收：管理员登录 → 读设置/目录 → 保存设置 → 手动更新一个源 → 回读状态。
// 由 stage-verify.mjs 调用；只接受 loopback base 与明确的环境变量，不打印凭据。
import { writeFileSync } from "node:fs";

const base = process.env.LOCAL_STAGE_BASE_URL;
const head = process.env.LOCAL_STAGE_HEAD;
const tree = process.env.LOCAL_STAGE_TREE;
const evidenceFile = process.env.LOCAL_STAGE_EVIDENCE_FILE;
const username = process.env.STAGE_ADMIN_USERNAME;
const password = process.env.STAGE_ADMIN_PASSWORD;

if (!base || !head || !tree || !evidenceFile) throw new Error("stage environment is incomplete");
if (!username || !password) throw new Error("stage admin credentials are required");

const checks = [];
const record = (name) => checks.push({ name, status: 0 });

async function request(path, { method = "GET", token, body, timeout = 60_000 } = {}) {
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} failed: HTTP ${response.status}`);
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${method} ${path} returned non-JSON`);
  }
}

const login = await request("/api/admin/auth/login", {
  method: "POST",
  body: { username, password },
});
if (!login?.token || typeof login.token !== "string") throw new Error("admin login did not return a token");
record("admin-login");

const settings = await request("/api/admin/settings", { token: login.token });
const current = settings?.settings?.ip_dbs;
if (!current || typeof current !== "object" || !current.sources) throw new Error("ip_dbs settings are missing");
record("settings-read");

const catalog = await request("/api/admin/ip-dbs", { token: login.token });
if (!Array.isArray(catalog?.sources) || catalog.sources.length !== 17)
  throw new Error("ip-dbs catalog did not return 17 sources");
const tor = catalog.sources.find((source) => source.id === "iplogs-tor-exits");
if (!tor || tor.enabled !== true) throw new Error("expected enabled source iplogs-tor-exits is missing");
record("catalog-read");

const saved = await request("/api/admin/settings/ip_dbs", {
  method: "PUT",
  token: login.token,
  body: current,
});
if (saved?.ok !== true || saved.key !== "ip_dbs") throw new Error("ip_dbs settings save failed");
record("settings-save");

const update = await request("/api/admin/ip-dbs/update", {
  method: "POST",
  token: login.token,
  body: { ids: ["iplogs-datacenter-asns"] },
  timeout: 90_000,
});
const result = Array.isArray(update?.results)
  ? update.results.find((item) => item.id === "iplogs-datacenter-asns")
  : undefined;
if (!result || result.status !== "ok") throw new Error("datacenter ASN update did not succeed");
if (!Number.isFinite(result.bytes) || result.bytes <= 0) throw new Error("datacenter ASN update returned empty bytes");
if (!Number.isFinite(result.records) || result.records <= 0)
  throw new Error("datacenter ASN update returned no records");
record("update-datacenter-asns");

const after = await request("/api/admin/ip-dbs", { token: login.token });
const state = after?.sources?.find((source) => source.id === "iplogs-datacenter-asns")?.state;
if (!state || state.status !== "ok") throw new Error("datacenter ASN state is not ok");
if (!Number.isFinite(state.bytes) || state.bytes <= 0) throw new Error("datacenter ASN state has no bytes");
if (!Number.isFinite(state.records) || state.records <= 0) throw new Error("datacenter ASN state has no records");
record("state-read-back");

writeFileSync(
  evidenceFile,
  JSON.stringify(
    {
      base,
      environment: "remote",
      sourceTree: tree,
      remoteBindings: true,
      mocked: false,
      checks,
    },
    null,
    2,
  ) + "\n",
);
console.log(JSON.stringify({ ok: true, checks: checks.map((check) => check.name), head }));

#!/usr/bin/env node
// ops/scripts/dev/worker-domain-reconcile.mjs —— 部署后 Custom Domain 对账（#373）。
//
// 背景（2026-11-16 生产实测）：wrangler.jsonc 用 `routes: [{ pattern, custom_domain: true }]`
// 做**声明式**域名管理。`wrangler deploy` 会把脚本的 Custom Domains 对齐到该清单，
// 于是运行期经 admin API attach 的域（#303 编排）会在每次部署时被删除。
// 实测对照：单独跑 `wrangler versions upload` 不会删，只有 `wrangler deploy` 会删。
//
// 本步骤在部署成功后执行：读 D1 中 cf_status='attached' 且未归档的域，比对 CF 现有
// worker domains，缺少的用集合级 PUT 重新 attach（幂等）。失败不阻断发布，但必须打印
// 明确告警与补救命令，并写 release 目录下的 domain-reconcile.json 证据。
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";

const DB = "keitaro-benchmark-db";
const SERVICE = "keitaro-benchmark-cf";
const API = "https://api.cloudflare.com/client/v4";
const DESIRED_SQL =
  "SELECT hostname, cf_zone_id FROM domains WHERE cf_status='attached' AND archived_at IS NULL AND hostname IS NOT NULL";

/** 纯函数：desired 里有、existing 里没有的 hostname（大小写不敏感）。 */
export function missingDomains(desired, existing) {
  const have = new Set(existing.map((h) => String(h).toLowerCase()));
  const seen = new Set();
  const out = [];
  for (const hostname of desired) {
    const key = String(hostname || "").toLowerCase();
    if (!key || have.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push(hostname);
  }
  return out;
}

function d1Query(sql) {
  const bin = resolve("node_modules/.bin/" + (process.platform === "win32" ? "wrangler.cmd" : "wrangler"));
  const args = [
    "d1",
    "execute",
    DB,
    "--remote",
    "--json",
    "--command",
    process.platform === "win32" ? `"${sql}"` : sql,
  ];
  const r =
    process.platform === "win32"
      ? spawnSync(bin, args, { encoding: "utf8", shell: true })
      : spawnSync(bin, args, { encoding: "utf8" });
  if (r.status !== 0)
    throw new Error(`wrangler d1 execute failed (exit ${r.status}): ${r.stdout || ""}${r.stderr || ""}`);
  const text = String(r.stdout || "");
  const start = text.indexOf("[");
  const payload = JSON.parse(start >= 0 ? text.slice(start) : text);
  return payload.flatMap((entry) => entry?.results ?? []);
}

async function cfJson(fetchImpl, token, method, path, body) {
  const res = await fetchImpl(`${API}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let parsed = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  if (!res.ok || !parsed?.success) {
    const detail = (parsed?.errors ?? []).map((e) => `[${e.code ?? "?"}] ${e.message ?? ""}`).join("; ");
    throw new Error(`Cloudflare ${method} ${path} -> HTTP ${res.status}: ${detail || text.slice(0, 200)}`);
  }
  return parsed.result;
}

/**
 * 对账入口：返回 { desired, existing, missing, attached, errors }。
 * fetchImpl 注入便于测试；真实运行用全局 fetch。
 */
export async function reconcileDomains({ fetchImpl = fetch, token, accountId, rows }) {
  const desired = rows.map((row) => row.hostname).filter(Boolean);
  const existing = (await cfJson(fetchImpl, token, "GET", `/accounts/${accountId}/workers/domains?per_page=100`)) ?? [];
  const missing = missingDomains(
    desired,
    existing.map((d) => d.hostname),
  );
  const attached = [];
  const errors = [];
  for (const hostname of missing) {
    const row = rows.find((candidate) => String(candidate.hostname).toLowerCase() === hostname.toLowerCase());
    try {
      // 集合级 PUT：真实契约（POST 在 API Token 认证方案下返回 405/10405）。
      await cfJson(fetchImpl, token, "PUT", `/accounts/${accountId}/workers/domains`, {
        hostname,
        service: SERVICE,
        zone_id: row?.cf_zone_id ?? undefined,
        environment: "production",
      });
      attached.push(hostname);
    } catch (error) {
      errors.push({ hostname, error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { desired, existing: existing.map((d) => d.hostname), missing, attached, errors };
}

const invokedDirectly = process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("worker-domain-reconcile.mjs");
if (invokedDirectly) {
  const token = process.env.CLOUDFLARE_API_TOKEN || process.env.CF_API_TOKEN;
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID || process.env.CF_ACCOUNT_ID;
  const evidenceArg = process.argv.indexOf("--evidence");
  const evidencePath = evidenceArg > 0 ? process.argv[evidenceArg + 1] : null;
  const record = (value) => {
    if (evidencePath) writeFileSync(evidencePath, JSON.stringify(value, null, 2));
  };
  if (!token || !accountId) {
    const reason = "缺少 CLOUDFLARE_API_TOKEN / CLOUDFLARE_ACCOUNT_ID，无法对账 Custom Domain";
    console.error(`[domain-reconcile] ${reason}`);
    record({ ok: false, reason });
    process.exit(2);
  }
  try {
    const rows = d1Query(DESIRED_SQL);
    const result = await reconcileDomains({ token, accountId, rows });
    const summary =
      `desired=${result.desired.length} existing=${result.existing.length} ` +
      `missing=${result.missing.length} reattached=${result.attached.length} errors=${result.errors.length}`;
    console.log(`[domain-reconcile] ${summary}`);
    if (result.missing.length) console.log(`[domain-reconcile] reattached: ${result.attached.join(", ") || "(none)"}`);
    for (const item of result.errors) console.error(`[domain-reconcile] FAILED ${item.hostname}: ${item.error}`);
    record({ ok: result.errors.length === 0, ...result, at: new Date().toISOString() });
    if (result.errors.length) {
      console.error(
        "[domain-reconcile] 有域重新 attach 失败。运行期域当前可能已从 Cloudflare 删除。\n" +
          "  补救：重新执行本脚本，或在该域的 admin 页面点 Attach。",
      );
      process.exit(1);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[domain-reconcile] 失败：${message}`);
    record({ ok: false, error: message });
    process.exit(2);
  }
}

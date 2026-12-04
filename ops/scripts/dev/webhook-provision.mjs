#!/usr/bin/env node
/**
 * webhook-provision.mjs —— 用 Cloudflare Tunnel 把本机 webhook 接收器暴露为公网 HTTPS 端点。
 *
 * 目标：让 GitHub **主动推送** webhook 到本机，而不是 agent 反复轮询 GitHub API。
 *
 * 安全与谨慎：
 *   - **默认只打印计划（dry-run）**，必须显式 --apply 才真正创建隧道/改 DNS。
 *   - 仅创建 / 复用**独立**隧道（默认 dsh-webhooks），不复用既有 keitaro/myvps
 *     —— 那两个已绑定别的主机与服务，抢占会造成串流风险。
 *   - 公网入口只有一条：<hostname> → http://localhost:<port>；其余路径 404。
 *   - 接收器本身强制 HMAC 校验且只绑定 127.0.0.1（见 webhook-receiver.mjs）。
 *
 * 用法：
 *   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
 *     node ops/scripts/dev/webhook-provision.mjs --host hooks.isuyee.com [--port 8788] [--apply]
 *
 * 产出：隧道 id / DNS 记录 / 后续需执行的 cloudflared 命令 / GitHub webhook 配置值。
 */

function arg(name, fallback = "") {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const TOKEN = process.env.CLOUDFLARE_API_TOKEN ?? "";
const ACCOUNT = process.env.CLOUDFLARE_ACCOUNT_ID ?? "";
const HOST = arg("host");
const PORT = Number(arg("port", "8788"));
const NAME = arg("name", "dsh-webhooks");
const APPLY = process.argv.includes("--apply");

if (!TOKEN || !ACCOUNT) {
  console.error("需要 CLOUDFLARE_API_TOKEN 与 CLOUDFLARE_ACCOUNT_ID");
  process.exit(1);
}
if (!HOST) {
  console.error("需要 --host <hostname>，例如 hooks.isuyee.com");
  process.exit(1);
}

const API = "https://api.cloudflare.com/client/v4";

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${TOKEN}`, "content-type": "application/json", ...(init.headers ?? {}) },
  });
  const json = await res.json();
  if (!json.success) {
    throw new Error(`${init.method ?? "GET"} ${path} -> ${res.status} ${JSON.stringify(json.errors ?? json)}`);
  }
  return json.result;
}

/** 由主机名推导 zone：逐级去掉最左 label 去找存在的 zone。 */
async function resolveZoneId(hostname) {
  const parts = hostname.split(".");
  for (let i = 1; i < parts.length - 1; i++) {
    const candidate = parts.slice(i).join(".");
    const zones = await api(`/zones?name=${encodeURIComponent(candidate)}`);
    if (zones.length) return { zoneId: zones[0].id, zoneName: candidate };
  }
  throw new Error(`找不到 ${hostname} 对应的 Cloudflare zone（需该域名已托管在本账户）`);
}

const ingress = [{ hostname: HOST, service: `http://localhost:${PORT}` }, { service: "http_status:404" }];

const plan = [];
plan.push(`1) 确保隧道存在：${NAME}`);
plan.push(`2) 写入 ingress：${HOST} -> http://localhost:${PORT}（其余 404）`);
plan.push(`3) 创建/更新 DNS：${HOST} CNAME <tunnel-id>.cfargotunnel.com（proxied）`);
plan.push(`4) 输出：cloudflared 运行命令 + GitHub webhook 配置值`);

console.log("=== 计划 ===");
for (const p of plan) console.log("  " + p);

if (!APPLY) {
  console.log("\n[dry-run] 未做任何改动。加 --apply 才会真正创建隧道与 DNS。");
  process.exit(0);
}

const { zoneId, zoneName } = await resolveZoneId(HOST);
console.log(`\n[1/3] zone=${zoneName} (${zoneId})`);

// 复用同名隧道，否则创建
const tunnels = await api(`/accounts/${ACCOUNT}/cfd_tunnel?is_deleted=false`);
let tunnel = tunnels.find((t) => t.name === NAME);
if (tunnel) {
  console.log(`      复用隧道 ${NAME} (${tunnel.id})`);
} else {
  tunnel = await api(`/accounts/${ACCOUNT}/cfd_tunnel`, {
    method: "POST",
    body: JSON.stringify({ name: NAME, config_src: "cloudflare" }),
  });
  console.log(`      已创建隧道 ${NAME} (${tunnel.id})`);
}

console.log(`[2/3] 写入 ingress`);
await api(`/accounts/${ACCOUNT}/cfd_tunnel/${tunnel.id}/configurations`, {
  method: "PUT",
  body: JSON.stringify({ config: { ingress } }),
});

console.log(`[3/3] 确保 DNS`);
const target = `${tunnel.id}.cfargotunnel.com`;
const existing = await api(`/zones/${zoneId}/dns_records?name=${encodeURIComponent(HOST)}`);
if (existing.length) {
  await api(`/zones/${zoneId}/dns_records/${existing[0].id}`, {
    method: "PATCH",
    body: JSON.stringify({ type: "CNAME", content: target, proxied: true }),
  });
  console.log(`      已更新 DNS ${HOST} -> ${target}`);
} else {
  await api(`/zones/${zoneId}/dns_records`, {
    method: "POST",
    body: JSON.stringify({ type: "CNAME", name: HOST, content: target, proxied: true }),
  });
  console.log(`      已创建 DNS ${HOST} -> ${target}`);
}

console.log(`
=== 完成，接下来两条命令 ===

A) 取值并启动隧道（本机，另开一个终端常驻）：
   cloudflared tunnel token ${tunnel.id}          # 打印 token
   cloudflared tunnel run --token <上面打印的 token>

B) 启动接收器（本机，另一个终端）：
   GITHUB_WEBHOOK_SECRET=$(openssl rand -hex 32) \\
     node ops/scripts/dev/webhook-receiver.mjs --port ${PORT}

C) GitHub 仓库 Settings → Webhooks → Add webhook：
   Payload URL : https://${HOST}/github
   Content type: application/json
   Secret      : 与上面 GITHUB_WEBHOOK_SECRET 相同
   Events      : 勾选 "Workflow runs" 与 "Pull requests"

验证：curl https://${HOST}/health   → {"ok":true,...}
`);

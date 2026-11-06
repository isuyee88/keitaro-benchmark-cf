// admin-auth.mjs —— FE4 验收：POST /api/admin/auth/login + Bearer 守卫。
// 断言：正确凭据 200 且拿到 token；坏口令 401；无 token 访问 /api/admin/clicks 401；
//        带 token 访问 200。纯读（clicks 只读）。经代理达 workers.dev。
//
// 用法：ADMIN_USERNAME=… ADMIN_PASSWORD=… node ops/scripts/dev/admin-auth.mjs [BASE_URL]
import { ProxyAgent } from "undici";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};
const USER = process.env.ADMIN_USERNAME;
const PASS = process.env.ADMIN_PASSWORD;

async function post(path, body) {
  const r = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
    ...TXT,
  });
  return { status: r.status, headers: r.headers, body: await r.json().catch(() => null) };
}

async function get(path, token) {
  const r = await fetch(`${BASE}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
    signal: AbortSignal.timeout(20000),
    ...TXT,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

async function main() {
  if (!USER || !PASS) {
    console.error("[admin-auth] 需要 ADMIN_USERNAME / ADMIN_PASSWORD 环境变量");
    process.exit(2);
  }
  const ok = await post("/api/admin/auth/login", { username: USER, password: PASS });
  const bad = await post("/api/admin/auth/login", { username: USER, password: `${PASS}-wrong` });
  const anon = await get("/api/admin/clicks?limit=1");
  const authed = await get("/api/admin/clicks?limit=1", ok.body?.token);
  const forged = await get("/api/admin/clicks?limit=1", "not-a-jwt");

  const pass =
    ok.status === 200 &&
    typeof ok.body?.token === "string" &&
    bad.status === 401 &&
    anon.status === 401 &&
    forged.status === 401 &&
    authed.status === 200;

  console.log(
    `[admin-auth] login ok=${ok.status} bad=${bad.status} anon=${anon.status} forged=${forged.status} authed=${authed.status}`,
  );
  console.log(`[admin-auth] ${pass ? "PASS" : "FAIL"}`);
  process.exitCode = pass ? 0 : 1;
}

main().catch((e) => {
  console.error("[admin-auth] fatal", e.message);
  process.exit(2);
});

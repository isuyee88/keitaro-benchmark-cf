// admin-crud.mjs —— FE4 验收：7 对象 create→read→update→delete→再查 404（T08 线上版）。
// 使用唯一后缀避免与存量数据冲突；失败也尽力清理已建对象。经代理达 workers.dev。
//
// 用法：ADMIN_USERNAME=… ADMIN_PASSWORD=… node ops/scripts/dev/admin-crud.mjs [BASE_URL]
import { ProxyAgent } from "undici";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};
const suffix = `smoke-${Date.now()}`;

const PAYLOADS = {
  offers: { name: `Offer ${suffix}`, url: `https://example.com/${suffix}` },
  campaigns: { name: `Campaign ${suffix}` },
  flows: { name: `Flow ${suffix}`, is_default: 1 },
  landings: { name: `Landing ${suffix}`, type: "redirect" },
  sources: { name: `Source ${suffix}`, type: "manual" },
  networks: { name: `Network ${suffix}` },
  domains: { hostname: `${suffix}.example.com` },
};

async function req(method, path, token, body) {
  const r = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
    ...TXT,
  });
  return { status: r.status, body: await r.json().catch(() => null) };
}

async function main() {
  const user = process.env.ADMIN_USERNAME;
  const pass = process.env.ADMIN_PASSWORD;
  if (!user || !pass) {
    console.error("[admin-crud] 需要 ADMIN_USERNAME / ADMIN_PASSWORD 环境变量");
    process.exit(2);
  }
  const login = await req("POST", "/api/admin/auth/login", null, { username: user, password: pass });
  const token = login.body?.token;
  if (login.status !== 200 || !token) {
    console.error(`[admin-crud] login failed ${login.status}`);
    process.exit(1);
  }

  const results = [];
  for (const [name, payload] of Object.entries(PAYLOADS)) {
    let id = null;
    let ok = false;
    try {
      const created = await req("POST", `/api/admin/${name}`, token, payload);
      id = created.body?.row?.id ?? null;
      const got = id ? await req("GET", `/api/admin/${name}/${id}`, token) : { status: 0 };
      const list = await req("GET", `/api/admin/${name}?limit=200`, token);
      const listed = (list.body?.rows ?? []).some((r) => r.id === id);
      const updated = id
        ? await req("PUT", `/api/admin/${name}/${id}`, token, {
            ...payload,
            name: `${payload.name ?? payload.hostname} v2`,
          })
        : { status: 0 };
      const del = id ? await req("DELETE", `/api/admin/${name}/${id}`, token) : { status: 0 };
      const gone = id ? await req("GET", `/api/admin/${name}/${id}`, token) : { status: 0 };
      ok =
        created.status === 201 &&
        !!id &&
        got.status === 200 &&
        listed &&
        updated.status === 200 &&
        del.status === 200 &&
        gone.status === 404;
      id = null; // 已删除
    } catch (e) {
      console.error(`[admin-crud] ${name} error: ${e.message}`);
    } finally {
      if (id) await req("DELETE", `/api/admin/${name}/${id}`, token).catch(() => {});
    }
    results.push(`${name}:${ok ? "PASS" : "FAIL"}`);
  }

  const allPass = results.every((r) => r.endsWith("PASS"));
  console.log(`[admin-crud] ${results.join(" ")}`);
  console.log(`[admin-crud] ${allPass ? "PASS" : "FAIL"}`);
  process.exitCode = allPass ? 0 : 1;
}

main().catch((e) => {
  console.error("[admin-crud] fatal", e.message);
  process.exit(2);
});

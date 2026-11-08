// prod-verify.mjs —— 生产域只读验收：健康 / SPA / 鉴权 · 会话 / 匿名拦截 / 点击 302。
// 用法：node ops/scripts/dev/prod-verify.mjs [base]
//  - base 默认 https://p.isuyee.com；大陆直连被拦 → 走代理（PROXY_URL，默认 127.0.0.1:7897）。
//  - 密钥从 .dev.vars 读取（仓库外配置，不打印值）；缺文件则跳过鉴权段并如实标记 SKIP。
// 设计为只读：不发 postback、不写 D1；/c 一次点击会落 AE（正常流量语义）。
import { readFileSync } from "node:fs";
import { ProxyAgent } from "undici";
import { healthyRelease } from "../ci/release-record.mjs";

const BASE = process.argv[2] || process.env.CLICK_BASE || "https://p.isuyee.com";
// PROXY_URL 语义修正（CI-5 绿路径三轮 fetch failed 实证）：空串 = 显式禁用代理（GHA runner
// 无本机代理），只有 unset 才回落默认 127.0.0.1:7897——`||` 会把空串当 falsy 吞掉，须用 in 检查。
const PROXY = process.env.PROXY_URL === undefined ? "http://127.0.0.1:7897" : process.env.PROXY_URL;
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};
const EXPECTED_RELEASE =
  process.env.EXPECTED_VERSION_ID || process.env.EXPECTED_VERSION_TAG
    ? { versionId: process.env.EXPECTED_VERSION_ID, versionTag: process.env.EXPECTED_VERSION_TAG }
    : undefined;

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");

async function signToken(payload, secret) {
  const sorted = Object.keys(payload)
    .sort()
    .reduce((o, k) => ((o[k] = payload[k]), o), {});
  const canonical = JSON.stringify(sorted);
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, enc.encode(canonical))).slice(0, 16);
  return `${b64url(sig)}.${b64url(enc.encode(canonical))}`;
}

function loadVars() {
  try {
    const out = {};
    for (const line of readFileSync(".dev.vars", "utf8").split(/\r?\n/)) {
      const m = line.match(/^([A-Z_]+)=(.*)$/);
      if (m) out[m[1]] = m[2];
    }
    return out;
  } catch {
    return null;
  }
}

/** 代理偶发 TLS reset：读请求重试 3 次；返回首个成功响应。 */
async function req(path, init = {}, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      return await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(20000), ...init, ...TXT });
    } catch (e) {
      if (i === tries - 1) throw e;
      await new Promise((r) => setTimeout(r, 1500));
    }
  }
}

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`[prod-verify] ${ok ? "✅" : "❌"} ${name} — ${detail}`);
}

async function main() {
  // A. 健康——部署后边缘传播有界重试（#110 rerun#1 误杀实证：部署完成 2.2s 内 health 命中
  // 旧边缘快照 env=local-dev → 误判回滚）。30s 窗口等边缘收敛；真竞态（僵尸裸部署抢占 prod
  // 槽位，env=local-dev/unknown 常驻）不受影响，依旧如实 FAIL 回滚。
  const HEALTH_TRIES = 6;
  const HEALTH_GAP_MS = 6000;
  let h,
    hb,
    healthOk = false;
  for (let i = 0; i < HEALTH_TRIES; i++) {
    h = await req("/api/health");
    hb = await h.json().catch(() => null);
    // schema 版本会随迁移递增（0000→0014 对应 1.0.0→1.12.0），不要断言精确值，只要求非空字符串。
    const dbVer = typeof hb?.db === "string" && hb.db.length > 0;
    healthOk = h.status === 200 && dbVer && healthyRelease(hb, EXPECTED_RELEASE);
    if (healthOk || i === HEALTH_TRIES - 1) break;
    console.log(
      `[prod-verify] ⏳ health env=${hb?.environment}（边缘可能未收敛），${HEALTH_GAP_MS / 1000}s 后重试 ${i + 1}/${HEALTH_TRIES - 1}`,
    );
    await new Promise((r) => setTimeout(r, HEALTH_GAP_MS));
  }
  check("health", healthOk, `${h.status} env=${hb?.environment} db=${hb?.db}`);

  // B. SPA 深链（非静态、非 /c|/api → 返回 index.html）
  const spa = await req("/reports/conversions");
  const spaBody = await spa.text();
  const spaOk = spa.status === 200 && /<div id="root">/.test(spaBody);
  check("spa-deeplink", spaOk, `${spa.status} html=${spaBody.length}B root=${/<div id="root">/.test(spaBody)}`);

  // C. 静态资源可经边缘
  const html = await (await req("/")).text();
  const asset = html.match(/\/assets\/[^"']+\.js/)?.[0];
  if (asset) {
    const a = await req(asset);
    check("static-asset", a.status === 200, `${asset} → ${a.status} ${a.headers.get("content-type") || "-"}`);
  } else {
    check("static-asset", false, "首页未找到 /assets/*.js 引用");
  }

  // D. 鉴权：匿名访问管理端点 → 401
  const anon = await req("/api/admin/conversions?limit=1");
  check("anon-401", anon.status === 401, `${anon.status} cache-control=${anon.headers.get("cache-control") || "-"}`);

  // E. 会话：login → /me → 带 token 读 conversions
  const vars = loadVars();
  if (!vars?.ADMIN_USERNAME || !vars?.ADMIN_PASSWORD) {
    console.log("[prod-verify] ⚠️ SKIP 鉴权段：.dev.vars 缺 ADMIN_USERNAME/ADMIN_PASSWORD");
  } else {
    const login = await req("/api/admin/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: vars.ADMIN_USERNAME, password: vars.ADMIN_PASSWORD }),
    });
    const lb = await login.json().catch(() => null);
    const token = lb?.token || lb?.data?.token;
    check("login", login.status === 200 && Boolean(token), `${login.status} token=${Boolean(token)}`);

    if (token) {
      const me = await req("/api/admin/auth/me", { headers: { authorization: `Bearer ${token}` } });
      const mb = await me.json().catch(() => null);
      check(
        "me",
        me.status === 200 && mb?.sub === vars.ADMIN_USERNAME && me.headers.get("cache-control") === "no-store",
        `${me.status} sub=${mb?.sub} no-store=${me.headers.get("cache-control") === "no-store"}`,
      );

      const conv = await req("/api/admin/conversions?limit=1", { headers: { authorization: `Bearer ${token}` } });
      const cb = await conv.json().catch(() => null);
      check(
        "conversions-authed",
        conv.status === 200 && Array.isArray(cb?.rows) && conv.headers.get("cache-control") === "no-store",
        `${conv.status} rows=${cb?.rows?.length} no-store=${conv.headers.get("cache-control") === "no-store"}`,
      );
    }
  }

  // F. 点击 → 302（需 CLICK_TOKEN_SECRET + KV offer 已 seed）
  if (!vars?.CLICK_TOKEN_SECRET) {
    console.log("[prod-verify] ⚠️ SKIP 点击段：.dev.vars 缺 CLICK_TOKEN_SECRET");
  } else {
    const stamp = Date.now();
    const token = await signToken(
      {
        campaignId: "camp-1",
        clickId: `prod-verify-${stamp}`,
        flowId: "flow-1",
        issuedAt: new Date().toISOString(),
        landingId: "landing-1",
        offerId: "offer-1",
        variant: "v1",
      },
      vars.CLICK_TOKEN_SECRET,
    );
    const c = await req(`/c/${token}`, { redirect: "manual", headers: { "user-agent": "prod-verify" } });
    check(
      "click-302",
      c.status === 302 && Boolean(c.headers.get("location")),
      `${c.status} loc=${c.headers.get("location") || "-"}`,
    );
  }

  const pass = results.every((r) => r.ok);
  console.log(`[prod-verify] ${pass ? "PASS" : "FAIL"} — ${results.filter((r) => r.ok).length}/${results.length}`);
  process.exitCode = pass ? 0 : 1;
}

main().catch((e) => {
  console.error("[prod-verify] fatal", e.message);
  process.exit(2);
});

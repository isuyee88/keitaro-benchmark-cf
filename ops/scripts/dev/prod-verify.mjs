// prod-verify.mjs —— 健康/SPA/鉴权验收，以及显式配置的一次真实测试点击。
// 用法：node ops/scripts/dev/prod-verify.mjs [base]
//  - base 默认 https://p.isuyee.com；大陆直连被拦 → 走代理（PROXY_URL，默认 127.0.0.1:7897）。
//  - AUTH_VARS_FILE（默认 .dev.vars）提供管理员凭据，不打印值；缺失按项 SKIP/strict FAIL。
//  - SMOKE_CLICK_FIXTURE_FILE 指向保留的测试对象配置；无自动 seed/删除，不依赖本地签名密钥。
// 只读管理查询和链接签发；/c 一次点击会写 AE/访客状态，不跟随外部跳转。
import { readFileSync } from "node:fs";
import { ProxyAgent } from "undici";
import { healthyRelease } from "../ci/release-record.mjs";
import { verifyConfiguredClick, summarizeVerification } from "./prod-smoke.mjs";
import {
  verificationProfile,
  deploymentSmokeVerification,
  renderVerificationOutput,
} from "./release-verification-profile.mjs";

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

function loadVars() {
  try {
    const out = {};
    for (const line of readFileSync(process.env.AUTH_VARS_FILE || ".dev.vars", "utf8").split(/\r?\n/)) {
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
  results.push({ name, status: ok ? "pass" : "fail" });
  console.log(`[prod-verify] ${ok ? "✅" : "❌"} ${name} — ${detail}`);
}

function skip(name, detail) {
  results.push({ name, status: "skip" });
  console.log(`[prod-verify] SKIP ${name} — ${detail}`);
}

async function main() {
  // Deployments reuse the exact release observations; no SPA, login, conversion or click request.
  if (verificationProfile(process.env.RELEASE_VERIFICATION_PROFILE) === "deployment-smoke") {
    if (!process.env.DEPLOYMENT_SMOKE_INPUT_FILE)
      throw new Error("DEPLOYMENT_SMOKE_INPUT_FILE required for exact release/source/artifact evidence");
    const input = JSON.parse(readFileSync(process.env.DEPLOYMENT_SMOKE_INPUT_FILE, "utf8"));
    const health = await req("/api/health", { redirect: "error" });
    if (health.status !== 200) throw new Error("Deployment health HTTP check failed");
    const record = deploymentSmokeVerification({
      ...input,
      snapshot: { ...input.snapshot, health: await health.json() },
    });
    process.stdout.write(renderVerificationOutput(record));
    return;
  }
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
  let adminToken;
  if (!vars?.ADMIN_USERNAME || !vars?.ADMIN_PASSWORD) {
    const authCheck = process.env.SMOKE_REQUIRE_AUTH === "1" ? (name, detail) => check(name, false, detail) : skip;
    for (const name of ["login", "me", "conversions-authed"])
      authCheck(name, "Missing ADMIN_USERNAME/ADMIN_PASSWORD in AUTH_VARS_FILE or .dev.vars.");
  } else {
    const login = await req("/api/admin/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: vars.ADMIN_USERNAME, password: vars.ADMIN_PASSWORD }),
    });
    const lb = await login.json().catch(() => null);
    const token = login.status === 200 ? lb?.token || lb?.data?.token : undefined;
    adminToken = token;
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
    } else {
      skip("me", "Login failed; authenticated session not verified.");
      skip("conversions-authed", "Login failed; authenticated conversions not verified.");
    }
  }

  // F. Explicit configured fixture, validated by the real tracking-link endpoint before one click.
  if (!vars?.ADMIN_USERNAME || !vars?.ADMIN_PASSWORD) {
    if (process.env.SMOKE_REQUIRE_CLICK === "1")
      check("click-302", false, "Configured click verification requires authentication.");
    else skip("click-302", "No authentication; actual click path was not verified.");
  } else {
    let fixture;
    if (process.env.SMOKE_CLICK_FIXTURE_FILE) {
      try {
        fixture = JSON.parse(readFileSync(process.env.SMOKE_CLICK_FIXTURE_FILE, "utf8"));
      } catch {
        throw new Error("Cannot read SMOKE_CLICK_FIXTURE_FILE as valid JSON.");
      }
    }
    const click = await verifyConfiguredClick({ base: BASE, fixture, adminToken, request: req });
    check("click-302", click.ok, click.detail);
  }
  const summary = summarizeVerification(results);
  console.log(
    `[prod-verify] ${summary.status.toUpperCase()} — passed=${summary.passed} failed=${summary.failed} skipped=${summary.skipped}`,
  );
  process.exitCode = summary.failed ? 1 : 0;
}

main().catch((e) => {
  console.error("[prod-verify] fatal", e.message);
  process.exit(2);
});

// attribution-e2e-cloud.mjs —— M4.2 云端端到端：点击 → postback 背填 → 归因读模型回查。
// 断言链：
//   E1 GET /c/<ct3> → 302（点击进 AE）；出站 subid 为 26 位 Crockford Base32 点击引用
//   E2 POST /api/postback（带该引用）→ 200，meta.clickId 解码为本次 click UUID
//   E3 GET /api/attribution?clickId=<decoded> → conversion 非 null 且 campaign/offer/flow/landing 与本次点击一致
// 经代理达 workers.dev（大陆直连被拦）。密钥从环境注入，不落仓库：
//   需 CLICK_TOKEN_SECRET、POSTBACK_KEY，加 ADMIN_TOKEN 或 ADMIN_USERNAME/ADMIN_PASSWORD。
// 注意：AE 入库有秒级延迟，E3 轮询最多 60s；超时如实 FAIL，不掩盖。
// staging 与生产共享模拟生产 Worker/D1：用户已授权联调写入点击/转化；删除需单独批准。
// 冒烟会留下 conv-e2e-* 行（不自动清理）；缺少管理员会话时在写入前退出。
import { ProxyAgent } from "undici";
import { adminErrorMessage, createAdminSession } from "./admin-session.mjs";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const SECRET = process.env.CLICK_SECRET || process.env.CLICK_TOKEN_SECRET || "";
const KEY = process.env.POSTBACK_KEY || "";
const PROXY = process.env.PROXY_URL ?? "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

const b64url = (bytes) => Buffer.from(bytes).toString("base64url");

/** ct3 规范：payload 按键名排序后 JSON，HMAC-SHA256 截 128-bit。 */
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

/** 公开探针遇网络失败重试 3 次；受保护读取失败即停止，写请求不重试。 */
async function getJson(path, admin, tries = 3) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = admin
        ? await admin.fetch(path)
        : await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(20000), ...TXT });
      return { status: r.status, body: await r.json() };
    } catch (e) {
      if (admin || i === tries - 1) throw e;
      await new Promise((res) => setTimeout(res, 1500));
    }
  }
}

async function main() {
  if (!SECRET || !KEY) {
    console.error("[attr-e2e] 需 CLICK_TOKEN_SECRET + POSTBACK_KEY（staging secrets）");
    process.exit(2);
  }
  const admin = await createAdminSession({ base: BASE, transport: TXT });
  // An explicitly supplied token may have expired; validate it before creating any traffic or conversions.
  await admin.fetch("/api/admin/auth/me");
  const health = await getJson("/api/health");
  console.log(`[attr-e2e] health → ${health.status}`);
  if (health.status !== 200) {
    process.exitCode = 1;
    return;
  }

  const stamp = Date.now();
  const token = await signToken(
    {
      campaignId: "camp-1",
      clickId: `link-${stamp}`,
      flowId: "flow-1",
      issuedAt: new Date().toISOString(),
      landingId: "landing-1",
      offerId: "offer-1",
      variant: "v1",
    },
    SECRET,
  );

  // E1 点击 → 302（offer KV 需已 seed，见 ops/runbook/deploy.md §4）
  // F1 起：clickId 每击新建，出站 subid 是 26 位点击引用；postback 用该引用，
  // click UUID 由 postback 的 meta.clickId 解码返回。
  const click = await fetch(`${BASE}/c/${token}`, {
    redirect: "manual",
    headers: { "user-agent": "hit-click-bench" },
    signal: AbortSignal.timeout(20000),
    ...TXT,
  });
  const location = click.headers.get("location") || "";
  const outboundToken = (() => {
    try {
      return new URL(location).searchParams.get("subid") || "";
    } catch {
      return "";
    }
  })();
  const outboundSubidShape = /^[0-9A-HJKMNP-TV-Z]{26}$/i.test(outboundToken);
  const e1 = click.status === 302 && Boolean(location) && outboundToken.length === 26 && outboundSubidShape;
  console.log(
    `[attr-e2e] E1 /c → ${click.status} outboundSubid=${Boolean(outboundToken)} shape26=${outboundSubidShape} ${e1 ? "✅" : "❌"}`,
  );
  if (!e1) {
    console.error("[attr-e2e] 出站 subid 缺失或不是 26 位点击引用，无法继续 postback");
    process.exitCode = 1;
    return;
  }

  // E2 postback → 幂等写入 + 同步背填
  const conversionId = `conv-e2e-${stamp}`;
  const pb = await fetch(`${BASE}/api/postback`, {
    method: "POST",
    headers: { "x-postback-key": KEY, "content-type": "application/json" },
    body: JSON.stringify({ clickId: outboundToken, conversionId, revenue: 7.77, payout: 2.22, status: "sale" }),
    signal: AbortSignal.timeout(20000),
    ...TXT,
  });
  const pbBody = await pb.json().catch(() => null);
  const decodedClickId = pbBody?.meta?.clickId || "";
  const e2 =
    pb.status === 200 &&
    pbBody?.meta?.inserted === true &&
    pbBody?.meta?.attribution === "updated" &&
    typeof decodedClickId === "string" &&
    decodedClickId.length > 0;
  console.log(
    `[attr-e2e] E2 postback → ${pb.status} inserted=${pbBody?.meta?.inserted === true} attributionUpdated=${pbBody?.meta?.attribution === "updated"} clickIdResolved=${Boolean(decodedClickId)} ${e2 ? "✅" : "❌"}`,
  );
  if (!e2) {
    console.error("[attr-e2e] postback 未确认写入/背填或未回填 click UUID，无法继续回查归因");
    process.exitCode = 1;
    return;
  }

  // E3 归因回查：AE 主路 + D1 背填附路都要命中
  const since = new Date(stamp - 3600_000).toISOString();
  let conversion = null;
  let matched = false;
  for (let i = 0; i < 12; i++) {
    const r = await getJson(
      `/api/attribution?clickId=${encodeURIComponent(decodedClickId)}&since_iso=${encodeURIComponent(since)}`,
      admin,
    );
    if (r.status !== 200) {
      console.log(`[attr-e2e] E3 轮询 ${i}: HTTP ${r.status}`);
    } else {
      matched = r.body?.matched === true;
      conversion = r.body?.conversion?.[0] ?? null;
      if (matched && conversion) break;
    }
    await new Promise((res) => setTimeout(res, 5000));
  }
  const e3 =
    matched === true &&
    conversion?.clickId === decodedClickId &&
    conversion?.campaignId === "camp-1" &&
    conversion?.offerId === "offer-1" &&
    conversion?.flowId === "flow-1" &&
    conversion?.landingId === "landing-1";
  console.log(
    `[attr-e2e] E3 attribution matched=${matched} conversionPresent=${Boolean(conversion)} cache=no-store ${e3 ? "✅" : "❌"}`,
  );

  const pass = e1 && e2 && e3;
  console.log(`[attr-e2e] ${pass ? "PASS" : "FAIL"} — 点击→背填→归因回查闭环`);
  process.exitCode = pass ? 0 : 1;
}

main().catch((e) => {
  console.error("[attr-e2e] fatal", adminErrorMessage(e));
  process.exitCode = 2;
});

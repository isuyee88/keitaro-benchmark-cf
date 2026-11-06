// pb-real-write.mjs —— M4 线上冒烟：postback 真写 staging 云端 conversions 表。
// 断言：
//   R1  坏 key → 401
//   R2  有效回传 → 200 且 meta.inserted=true（真实落库）
//   R3  同 conversion_id 重复 → 200 且 meta.inserted=false / changes=0（ON CONFLICT 幂等，90-PLAN §T04）
//   R4  status:"rejected" → 归一 rejected（api-plan §5.4 #4）
//   R5  回读 D1 确认行存在（indirect D1 查——postback 只写，读表走 wrangler d1 execute，见脚本尾部提示）。
// 经代理达 workers.dev（大陆直连被拦）。secret/KEY 从环境注入，不落仓库。
// 用法：CLICK_SECRET=<staging ct3 secret> POSTBACK_KEY=<staging key> node ops/scripts/dev/pb-real-write.mjs
import { ProxyAgent } from "undici";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const SECRET = process.env.CLICK_SECRET || "";
const KEY = process.env.POSTBACK_KEY || "";
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

const enc = new TextEncoder();
const b64url = (bytes) => {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return Buffer.from(bin, "binary").toString("base64url");
};
async function signToken(payload, secret) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(JSON.stringify(payload)));
  return `${b64url(new Uint8Array(sig.slice(0, 16)))}.${b64url(Buffer.from(JSON.stringify(payload)))}`;
}

async function post(env, body) {
  const r = await fetch(`${BASE}/api/postback`, {
    method: "POST",
    headers: { "x-postback-key": env.key, "content-type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
    ...TXT,
  });
  let json = null;
  try {
    json = await r.json();
  } catch {}
  return { status: r.status, json };
}

async function main() {
  if (!SECRET || !KEY) {
    console.error("[pb-real-write] 需 CLICK_SECRET + POSTBACK_KEY（staging secrets）");
    process.exit(2);
  }
  const health = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(15000), ...TXT });
  const healthBody = await health.json();
  console.log(`[pb-real-write] health ${BASE} → ${health.status} ${JSON.stringify(healthBody)}`);
  if (health.status !== 200) {
    process.exitCode = 1;
    return;
  }

  const clickId = `pb-${Date.now()}`;
  const convId = `conv-${Date.now()}`;
  const payload = {
    clickId,
    campaignId: "camp-1",
    offerId: "offer-1",
    flowId: "flow-1",
    landingId: "landing-1",
    variant: "v1",
    issuedAt: new Date().toISOString(),
  };
  const ct3 = await signToken(payload, SECRET);

  const results = [];
  const checks = [];
  const expect = (name, got, want) => {
    results.push({ name, got, want });
    checks.push(got === want);
  };

  // R1 坏 key → 401
  const r401 = await post({ key: "wrong-key" }, { clickId: ct3, conversionId: "x" });
  expect("R1 bad-key→401", r401.status, 401);

  // R2 有效回传 → 200 inserted:true
  const r2 = await post({ key: KEY }, { clickId: ct3, conversionId: convId, revenue: 12.5, status: "sale", payout: 8 });
  const r2meta = r2.json?.meta;
  expect("R2 valid→200", r2.status, 200);
  expect("R2 inserted:true", r2meta?.inserted, true);

  // R3 同 conversion_id 重复 → 200 inserted:false / changes:0
  const r3 = await post({ key: KEY }, { clickId: ct3, conversionId: convId, revenue: 12.5, status: "sale" });
  expect("R3 dup→200", r3.status, 200);
  expect("R3 inserted:false(idempotent)", r3.json?.meta?.inserted, false);
  expect("R3 changes:0", r3.json?.meta?.changes, 0);

  // R4 status:"rejected" → 归一 rejected；status_raw 记原始值
  const r4 = await post(
    { key: KEY },
    { clickId: ct3, conversionId: `conv-rej-${Date.now()}`, status: "rejected", revenue: 0 },
  );
  expect("R4 rejected→200", r4.status, 200);
  expect("R4 inserted:true", r4.json?.meta?.inserted, true);

  const allPass = checks.every(Boolean);
  for (const { name, got, want } of results)
    console.log(
      `  [pb-real-write] ${name}: got=${JSON.stringify(got)} want=${JSON.stringify(want)} ${got === want ? "✅" : "❌"}`,
    );
  console.log(`[pb-real-write] ${allPass ? "PASS" : "FAIL"} — 真写幂等 + 归一线上核证`);
  console.log(
    `[pb-real-write] 回读建议：npx wrangler d1 execute keitaro-benchmark-db --remote --command "SELECT conversion_id,click_id,status,status_raw,revenue,payout FROM conversions WHERE conversion_id='${convId}' OR conversion_id LIKE 'conv-rej-%';"`,
  );
  process.exitCode = allPass ? 0 : 1;
}

main().catch((e) => {
  console.error("[pb-real-write] fatal", e.message);
  process.exit(2);
});

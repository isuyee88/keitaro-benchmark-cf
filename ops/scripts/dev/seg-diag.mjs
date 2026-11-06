// seg-diag.mjs —— 分段定位 /c 热路径瓶颈：边缘/代理 | crypto | KV | DO。
//   c/bad-token            → 422（crypto 前即 fail，不含 KV/DO）
//   c/<validsig>/missing   → 404（含 crypto 验签 + KV.get miss，不含 DO/AE）
//   c/<validsig>           → 302（完整：crypto + KV hit + DO + AE）
// 三者 p50 相减 → 各段增量。
import { performance } from "node:perf_hooks";
import { ProxyAgent } from "undici";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const SECRET = process.env.CLICK_SECRET || process.argv[3] || "";
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};
const R = Number(process.env.R || 15);

const enc = new TextEncoder();
function b64url(b) {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return Buffer.from(s, "binary").toString("base64url");
}
async function hmacTrunc(secret, payload) {
  const k = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(payload));
  return new Uint8Array(sig.slice(0, 16));
}
async function sign(payload, secret) {
  const c = JSON.stringify(
    Object.keys(payload)
      .sort()
      .reduce((o, k) => ((o[k] = payload[k]), o), {}),
  );
  const sig = await hmacTrunc(secret, c);
  return `${b64url(sig)}.${b64url(Buffer.from(c))}`;
}
const mkTok = (offerId) =>
  sign(
    {
      clickId: `seg-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      campaignId: "camp-1",
      offerId,
      flowId: "flow-1",
      landingId: "landing-1",
      variant: "v1",
      issuedAt: new Date().toISOString(),
    },
    SECRET,
  );

async function bath(label, url) {
  for (let i = 0; i < 2; i++) {
    try {
      await fetch(url, { redirect: "manual", signal: AbortSignal.timeout(20000), ...TXT });
    } catch {}
  }
  const t = [];
  for (let i = 0; i < R; i++) {
    const s = performance.now();
    try {
      await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(20000),
        headers: { "user-agent": "seg-diag" },
        ...TXT,
      });
    } catch (e) {
      console.log(`  [${label}] err ${e.message}`);
    }
    t.push(performance.now() - s);
  }
  t.sort((a, b) => a - b);
  const p = (q) => t[Math.min(t.length - 1, Math.floor((q / 100) * t.length))];
  console.log(
    `${label.padEnd(30)} p50=${p(50).toFixed(0)} p95=${p(95).toFixed(0)} p100=${p(100).toFixed(0)} (n=${t.length})`,
  );
  return p(50);
}

async function main() {
  if (!SECRET) {
    console.error("need CLICK_SECRET");
    process.exit(2);
  }
  const bad = await bath("422 crypto-only", `${BASE}/c/${"deadbeef".repeat(8)}`);
  const miss = await bath("404 crypto+KV-miss", `${BASE}/c/${await mkTok("offer-missing")}`);
  const full = await bath("302 full-path", `${BASE}/c/${await mkTok("offer-1")}`);
  console.log("\n[seg-diag] 段增量估算（p50 相减，仅参考）:");
  console.log(`  proxy+edge ≈ ${bad.toFixed(0)}ms`);
  console.log(`  +KV    ≈ ${miss.toFixed(0) - bad.toFixed(0)}ms`);
  console.log(`  +DO+AE ≈ ${full.toFixed(0) - miss.toFixed(0)}ms`);
}

main().catch((e) => {
  console.error("[seg-diag] fatal", e.message);
  process.exit(2);
});

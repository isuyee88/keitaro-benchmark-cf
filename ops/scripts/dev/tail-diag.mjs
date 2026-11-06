// tail-diag.mjs —— 诊断 p100 尾部来自冷启动/DO 首实例 vs 稳态。输出每次耗时分布 + 各部分。
// 用法：CLICK_BASE=... CLICK_SECRET=... node ops/scripts/dev/tail-diag.mjs
// - round1 丢弃（冷启动 + DO 首实例），round2 测稳态。
import { performance } from "node:perf_hooks";
import { ProxyAgent } from "undici";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const SECRET = process.env.CLICK_SECRET || process.argv[3] || "";
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897";
const CONC = Number(process.env.CONC || 1);
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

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

async function main() {
  if (!SECRET) {
    console.error("need CLICK_SECRET");
    process.exit(2);
  }
  const token = await sign(
    {
      clickId: `tail-${Date.now()}`,
      campaignId: "camp-1",
      offerId: "offer-1",
      flowId: "flow-1",
      landingId: "landing-1",
      variant: "v1",
      issuedAt: new Date().toISOString(),
    },
    SECRET,
  );

  const WARM = 3,
    ROUND = 30;
  const timeReq = async () => {
    const t0 = performance.now();
    await fetch(`${BASE}/c/${token}`, {
      redirect: "manual",
      signal: AbortSignal.timeout(15000),
      headers: { "user-agent": "tail-diag" },
      ...TXT,
    });
    return performance.now() - t0;
  };
  // 预热（冷启动 + DO 首实例）
  for (let i = 0; i < WARM; i++) await timeReq();
  // 稳态取样
  const times = Array.from({ length: ROUND }, async () => timeReq());
  const all = await Promise.all(times);
  all.sort((a, b) => a - b);
  const p = (q) => all[Math.min(all.length - 1, Math.floor((q / 100) * all.length))];
  console.log("[tail-diag] warmup done; steady-state:", all.length, "reqs");
  console.log(
    `  p50=${p(50).toFixed(1)}  p90=${p(90).toFixed(1)}  p95=${p(95).toFixed(1)}  p99=${p(99).toFixed(1)}  p100=${p(100).toFixed(1)}`,
  );
  console.log(
    "[tail-diag] slowest 5:",
    all
      .slice(-5)
      .map((x) => x.toFixed(1))
      .join(", "),
    "ms",
  );
}

main().catch((e) => {
  console.error("[tail-diag] fatal", e.message);
  process.exit(2);
});

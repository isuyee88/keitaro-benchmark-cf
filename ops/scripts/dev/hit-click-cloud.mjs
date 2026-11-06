// hit-click-cloud.mjs —— M3.2 云端点击链路 TTFB（staging workers.dev → prod p.isuyee.com）。
// 复用 M2 本地方法，但用 staging secret 签 ct3 token + 走代理达云端。
// 判据：p100<300ms，落点用 Server-Timing: worker;dur= 的 source-own 耗时（隔离代理/边缘往返），
//       即“回源测”——响应头带 worker;dur 时以它为真实 worker 速率；否则退回端到端 p100。
// 用法：
//   CLICK_BASE=... CLICK_SECRET=... node ops/scripts/dev/hit-click-cloud.mjs
import { performance } from "node:perf_hooks";
import { ProxyAgent } from "undici";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const SECRET = process.env.CLICK_SECRET || process.argv[3] || "";
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897";
const N = Number(process.env.N || 200);
const CONC = Number(process.env.CONC || 20);
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

const enc = new TextEncoder();
function b64url(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return Buffer.from(bin, "binary").toString("base64url");
}
async function hmacTrunc(secret, payload) {
  const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, [
    "sign",
  ]);
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payload));
  return new Uint8Array(sig.slice(0, 16));
}
async function signToken(payload, secret) {
  const canonical = JSON.stringify(
    Object.keys(payload)
      .sort()
      .reduce((o, k) => ((o[k] = payload[k]), o), {}),
  );
  const sig = await hmacTrunc(secret, canonical);
  return `${b64url(sig)}.${b64url(Buffer.from(canonical))}`;
}
// 从 Server-Timing 头解析 worker;dur= 值（worker 自身处理耗时）
function serverWorkerMs(headers) {
  const st = headers.get("server-timing") || "";
  const m = st.match(/worker;\s*dur=([\d.]+)/);
  return m ? +m[1] : null;
}

async function main() {
  if (!SECRET) {
    console.error("[hit-click-cloud] 需 CLICK_SECRET（staging CLICK_TOKEN_SECRET）");
    process.exit(2);
  }
  const h = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(15000), ...TXT });
  const hb = await h.json();
  console.log(`[hit-click-cloud] health ${BASE} → ${h.status} ${JSON.stringify(hb)}`);
  if (h.status !== 200) {
    process.exitCode = 1;
    return;
  }

  const token = await signToken(
    {
      clickId: `perf-${Date.now()}`,
      campaignId: "camp-1",
      offerId: "offer-1",
      flowId: "flow-1",
      landingId: "landing-1",
      variant: "v1",
      issuedAt: new Date().toISOString(),
    },
    SECRET,
  );

  const probe = await fetch(`${BASE}/c/${token}`, {
    redirect: "manual",
    signal: AbortSignal.timeout(15000),
    headers: { "user-agent": "hit-click-bench" },
    ...TXT,
  });
  const probeSt = serverWorkerMs(probe.headers);
  console.log(
    `[hit-click-cloud] probe /c → ${probe.status} loc=${probe.headers.get("location") || "-"} server-timing=${probeSt ?? "n/a"}`,
  );
  if (probe.status !== 302) {
    console.error("[hit-click-cloud] /c 非 302，中止 TTFB");
    process.exitCode = 1;
    return;
  }

  const times = [];
  const workers = Array.from({ length: Math.min(CONC, N) }, () =>
    (async () => {
      for (let i = 0; i < Math.ceil(N / CONC); i++) {
        if (times.length >= N) break;
        const t0 = performance.now();
        try {
          const r = await fetch(`${BASE}/c/${token}`, {
            redirect: "manual",
            signal: AbortSignal.timeout(15000),
            headers: { "user-agent": "hit-click-bench" },
            ...TXT,
          });
          const w = serverWorkerMs(r.headers);
          times.push(w ?? performance.now() - t0); // 有 Server-Timing 用 worker 耗时，否则端到端
        } catch {}
      }
    })(),
  );
  await Promise.all(workers);

  times.sort((a, b) => a - b);
  const p = (q) => (times.length ? times[Math.min(times.length - 1, Math.floor((q / 100) * times.length))] : 0);
  const report = {
    n: times.length,
    p50: +p(50).toFixed(2),
    p95: +p(95).toFixed(2),
    p99: +p(99).toFixed(2),
    p100: +p(100).toFixed(2),
  };
  console.log("[hit-click-cloud] report(worker Server-Timing 口径)", JSON.stringify(report));
  const ok = report.n === N && report.p100 < 300;
  console.log(`[hit-click-cloud] ${ok ? "PASS" : "FAIL"} → p100=${report.p100}ms (<300ms), n=${report.n}/${N}`);
  process.exitCode = ok ? 0 : 1;
}

main().catch((e) => {
  console.error("[hit-click-cloud] fatal", e.message);
  process.exit(2);
});

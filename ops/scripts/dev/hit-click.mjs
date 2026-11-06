// hit-click.mjs —— T02 点击链路 TTFB 基准（M2 验收硬门槛 p100 < 300ms）。
// 打法：起 wrangler dev --local 后，构造合法 ct3 token（本地密钥自制），向 /c/:token 发 N 次，
// 命中真实 KV（已预置 offer）+ DO 去重 + AE（本地丢弃）→ 采 redirect 302 TTFB。
// 输出 p50 / p95 / p99 / p100，并断言全部 < 300ms；不满足退出码 1。
import { performance } from "node:perf_hooks";
import { execFileSync } from "node:child_process";

// —— 内联 HMAC 签 (避免 esm ts loader) ——
const SECRET = "local-click-secret-A-rand-8f3a2c1e"; // 对应 .dev.vars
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
async function signToken(payload) {
  const canonical = JSON.stringify(
    Object.keys(payload)
      .sort()
      .reduce((o, k) => ((o[k] = payload[k]), o), {}),
  );
  const sig = await hmacTrunc(SECRET, canonical);
  return `${b64url(sig)}.${b64url(Buffer.from(canonical))}`;
}

const BASE = process.env.CLICK_BASE || "http://localhost:8787";
const N = Number(process.env.N || 1000);
const CONC = Number(process.env.CONC || 50);

async function main() {
  // 造 offer 已在 seed-kv.mjs 预置；这里再确保一次（幂等）。
  try {
    execFileSync("node", ["ops/scripts/dev/seed-kv.mjs"], { stdio: "inherit" });
  } catch {}

  // 探活
  await waitHealthy();

  const token = await signToken({
    clickId: `perf-${Date.now()}`,
    campaignId: "camp-1",
    offerId: "offer-1",
    flowId: "flow-1",
    landingId: "landing-1",
    variant: "v1",
    issuedAt: new Date().toISOString(),
  });

  const times = [];
  // 并发批
  const workers = Array.from({ length: Math.min(CONC, N) }, () =>
    (async () => {
      for (let i = 0; i < Math.ceil(N / CONC); i++) {
        if (times.length >= N) break;
        const t0 = performance.now();
        try {
          await fetch(`${BASE}/c/${token}`, {
            redirect: "manual",
            headers: { "user-agent": "hit-click-bench", "cf-connecting-ip": "9.9.9.9" },
          });
          times.push(performance.now() - t0);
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
  console.log("[hit-click] report", JSON.stringify(report));
  const ok = report.n === N && report.p100 < 300;
  console.log(`[hit-click] ${ok ? "PASS" : "FAIL"} → p100=${report.p100}ms (<300ms required), n=${report.n}/${N}`);
  process.exitCode = ok ? 0 : 1; // 退出码而非 process.exit（规避 Windows libuv UV_HANDLE_CLOSING 断言）
}

async function waitHealthy() {
  for (let i = 0; i < 20; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.status === 200) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("wrangler dev not healthy at " + BASE);
}

main().catch((e) => {
  console.error("[hit-click] fatal", e);
  process.exit(2);
});

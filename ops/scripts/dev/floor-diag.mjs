// floor-diag.mjs —— 分离「代理中继开销 + 边缘往返」基础时延 vs worker 业务开销。
// 取同一代理路径下三类请求的时延：
//   1) /api/health：worker 最简只读（无 DO/无 AE/无 crypto）→ = 基础地板
//   2) /c/:token 非法 token（走 crypto 验签失败，无 DO/AE）→ = 地板 + 验签
//   3) /c/:token 合法（完整热路径）→ = 全链路
// 若 (1) 的 p100 已远超 300ms，说明瓶颈在代理/边缘往返，不在 worker 代码。
import { performance } from "node:perf_hooks";
import { ProxyAgent } from "undici";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};
const R = Number(process.env.R || 15);

async function bath(label, makeUrl) {
  for (let i = 0; i < 2; i++) {
    try {
      await fetch(makeUrl(), { redirect: "manual", signal: AbortSignal.timeout(20000), ...TXT });
    } catch {}
  } // warm
  const t = [];
  for (let i = 0; i < R; i++) {
    const s = performance.now();
    try {
      await fetch(makeUrl(), {
        redirect: "manual",
        signal: AbortSignal.timeout(20000),
        headers: { "user-agent": "floor-diag" },
        ...TXT,
      });
    } catch (e) {
      console.log(`  [${label}] req err ${e.message}`);
    }
    t.push(performance.now() - s);
  }
  t.sort((a, b) => a - b);
  const p = (q) => t[Math.min(t.length - 1, Math.floor((q / 100) * t.length))];
  console.log(
    `${label.padEnd(26)} p50=${p(50).toFixed(0)}ms p95=${p(95).toFixed(0)}ms p100=${p(100).toFixed(0)}ms  (n=${t.length})`,
  );
}

async function main() {
  const bad = "deadbeef".repeat(8); // 非法 token → 422
  await bath("health(worker最简)", () => `${BASE}/api/health`);
  await bath("c/bad-token(验签失败)", () => `${BASE}/c/${bad}`);
  console.log("[floor-diag] 若 health p100≈/c bad 且已≈几百ms，瓶颈=代理/边缘；合法 /c 另含 DO+KV+AE。");
}

main().catch((e) => {
  console.error("[floor-diag] fatal", e.message);
  process.exit(2);
});

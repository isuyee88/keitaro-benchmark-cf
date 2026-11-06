// cloud-health.mjs —— M3.1 云端部署通道验收：workers.dev /api/health 200 + /c 302。
// 用法：node ops/scripts/dev/cloud-health.mjs [base]
//  - base 默认 https://keitaro-benchmark-cf.suyee88.workers.dev
//  - 大陆出口直连 workers.dev 被拦 → 支持经代理（默认 127.0.0.1:7897，可用 env PROXY_URL 覆盖/留空直连）。
// 断言：/api/health == 200 且 body.status == 'ok'；/c/<token> 需合法 ct3 + KV already-seeded + secret 已配，
//       否则返回 422/404——脚本把「健康 200」作硬门槛，/c 状态实测输出退出码 1（因依赖 staging secret）。
import { performance } from "node:perf_hooks";
import { ProxyAgent } from "undici";

const BASE = process.argv[2] || process.env.CLICK_BASE || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897"; // 空串则直连
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

async function main() {
  // ① /api/health 200（硬门槛）
  const t0 = performance.now();
  const r = await fetch(`${BASE}/api/health`, { signal: AbortSignal.timeout(15000), ...TXT });
  const dt = +(performance.now() - t0).toFixed(1);
  const body = await r.json();
  const healthOk = r.status === 200 && body.status === "ok";
  console.log(`[cloud-health] GET /api/health → ${r.status} (${dt}ms) ${JSON.stringify(body)}`);
  console.log(`[cloud-health] health ${healthOk ? "PASS" : "FAIL"}`);

  // ② /c 探测（依赖 staging secret + KV offer；未配 secret 时为 422，脚本如实留痕不掩盖）
  let clickNote = "SKIP（/c 需 staging secret + KV offer，见 ops/runbook/deploy.md §4）";
  try {
    const rc = await fetch(`${BASE}/c/probe-token`, { redirect: "manual", signal: AbortSignal.timeout(15000), ...TXT });
    clickNote = `GET /c/probe-token → ${rc.status} (${rc.headers.get("location") || "no-location"})`;
  } catch (e) {
    clickNote = `GET /c → ${e.message}`;
  }
  console.log(`[cloud-health] ${clickNote}`);

  process.exitCode = healthOk ? 0 : 1;
}

main().catch((e) => {
  console.error("[cloud-health] fatal", e.message);
  process.exit(2);
});

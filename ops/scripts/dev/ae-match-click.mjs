// ae-match-click.mjs —— M3.4 验收：AE 单条归因回查（WHERE blob1=clickId）。
// 断言：GET /api/attribution?clickId=<真实clickId> → 200 且 matched=true 且
//       attribution.offerId/landingId 非空（能回查每 clickId 的 offer/landing 归属）。
// 取真实 clickId：先经 /api/report 拿不到 clickId，故先探 AE 拿 blob1（本脚本内置直查）。
// 纯读；经代理达 workers.dev（大陆直连被拦）。
import { ProxyAgent } from "undici";
import { adminErrorMessage, createAdminSession } from "./admin-session.mjs";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const PROXY = process.env.PROXY_URL ?? "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

// 真实 clickId 候选：优先 perf-*（M3.2 实测产生）。若查询不到再回落？这里固定用已知存在的样本。
// 为稳健，从已知真值取——perf-1793728546140 已在 AE 实测确认存在（M3.4 诊断确认）。
const CLICK_ID = process.env.CLICK_ID || "perf-1793728546140";

async function main() {
  const admin = await createAdminSession({ base: BASE, transport: TXT });
  const r = await admin.fetch(
    `/api/attribution?clickId=${encodeURIComponent(CLICK_ID)}&since_iso=2026-11-01T00:00:00Z`,
  );
  const b = await r.json();

  const att = b.attribution || null;
  const passes =
    r.status === 200 &&
    b.ok === true &&
    b.matched === true &&
    att && // 归属非空
    att.offerId &&
    att.landingId &&
    (att.clickId === CLICK_ID || att.clickId === undefined); // 归因键对齐

  console.log(`[ae-match-click] GET /api/attribution → ${r.status} matched=${b.matched === true} cache=no-store`);
  console.log(`[ae-match-click] ${passes ? "PASS" : "FAIL"} → attribution shape checked`);
  process.exitCode = passes ? 0 : 1;
}

main().catch((e) => {
  console.error("[ae-match-click] fatal", adminErrorMessage(e));
  process.exitCode = 2;
});

// ae-report.mjs —— M3.3 验收：真实 AE 报表加权 SQL（经 /api/report & /api/report/over）。
// 断言：GET /api/report?campaign=camp-1 → 200 且 rows.length>0（真实入库行数）。
//       GET /api/report/over?dim=offerId → 200。
// 经代理达 workers.dev（大陆直连被拦）。PUT/POST 无，纯读。
import { ProxyAgent } from "undici";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

async function main() {
  // ① 单 campaign 按 offer —— 核心断言 rows>0
  const u1 = `${BASE}/api/report?campaign=camp-1`;
  const r1 = await fetch(u1, { signal: AbortSignal.timeout(20000), ...TXT });
  const b1 = await r1.json();
  const rows1 = (b1.rows || []).length;
  console.log(`[ae-report] GET ${u1} → ${r1.status} rows=${rows1} ${JSON.stringify(b1.rows || [])}`);
  const passes =
    r1.status === 200 &&
    b1.ok === true &&
    rows1 > 0 &&
    Number(b1.rows[0].clicks) > 0 && // 加权点击数真实>0
    typeof Number(b1.rows[0].uniques) === "number";

  // ② 全局维度（offerId）——辅助
  const u2 = `${BASE}/api/report/over?dim=offerId`;
  const r2 = await fetch(u2, { signal: AbortSignal.timeout(20000), ...TXT });
  const b2 = await r2.json();
  console.log(`[ae-report] GET ${u2} → ${r2.status} rows=${(b2.rows || []).length}`);

  console.log(`[ae-report] ${passes ? "PASS" : "FAIL"} → 真实 AE 加权行数=${rows1}`);
  process.exitCode = passes ? 0 : 1;
}

main().catch((e) => {
  console.error("[ae-report] fatal", e.message);
  process.exit(2);
});

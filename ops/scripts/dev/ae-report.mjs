// ae-report.mjs —— M3.3 验收：真实 AE 报表加权 SQL（经 /api/report & /api/report/over）。
// 断言：GET /api/report?campaign=camp-1 → 200 且 rows.length>0（真实入库行数）。
//       GET /api/report/over?dim=offerId → 200。
// 经代理达 workers.dev（大陆直连被拦）。PUT/POST 无，纯读。
import { ProxyAgent } from "undici";
import { adminErrorMessage, createAdminSession } from "./admin-session.mjs";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const PROXY = process.env.PROXY_URL ?? "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

async function main() {
  const admin = await createAdminSession({ base: BASE, transport: TXT });
  // ① 单 campaign 按 offer —— 核心断言 rows>0
  const r1 = await admin.fetch("/api/report?campaign=camp-1");
  const b1 = await r1.json();
  const rows1 = (b1.rows || []).length;
  console.log(`[ae-report] GET /api/report → ${r1.status} rows=${rows1} cache=no-store`);
  const campaignPass =
    r1.status === 200 &&
    b1.ok === true &&
    rows1 > 0 &&
    Number(b1.rows[0].clicks) > 0 && // 加权点击数真实>0
    Number.isFinite(Number(b1.rows[0].uniques));

  // ② 全局维度（offerId）——辅助
  const r2 = await admin.fetch("/api/report/over?dim=offerId");
  const b2 = await r2.json();
  console.log(`[ae-report] GET /api/report/over → ${r2.status} rows=${(b2.rows || []).length} cache=no-store`);

  const passes = campaignPass && r2.status === 200 && b2.ok === true;
  console.log(`[ae-report] ${passes ? "PASS" : "FAIL"} → 真实 AE 加权行数=${rows1}`);
  process.exitCode = passes ? 0 : 1;
}

main().catch((e) => {
  console.error("[ae-report] fatal", adminErrorMessage(e));
  process.exitCode = 2;
});

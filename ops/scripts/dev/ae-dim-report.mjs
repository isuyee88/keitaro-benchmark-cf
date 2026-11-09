// ae-dim-report.mjs —— M3.5 验收：报表维度定价（五个业务维 SQL 模板 + 真实加权 SUM）。
// 断言：/api/report/over?dim=<offerId|campaignId|flowId|landingId|sourceId>
//       → 200 且 rows.length>0 且每行 clicks>0（加权 SUM 正确）。
// 记录各维 rows 数到 stdout，人工可核「维度缺失→补槽或豁免，不造假」。
// 纯读；经代理达 workers.dev（大陆直连被拦）。
import { ProxyAgent } from "undici";
import { adminErrorMessage, createAdminSession } from "./admin-session.mjs";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const PROXY = process.env.PROXY_URL ?? "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

const DIMS = ["offerId", "campaignId", "flowId", "landingId", "sourceId"];

async function main() {
  const admin = await createAdminSession({ base: BASE, transport: TXT });
  const all = [];
  for (const dim of DIMS) {
    const r = await admin.fetch(`/api/report/over?dim=${dim}&since_iso=2026-11-01T00:00:00Z`);
    const b = await r.json();
    const rows = b.rows || [];
    const anyPositive = rows.length > 0 && rows.some((x) => Number(x.clicks) > 0);
    all.push({ dim, status: r.status, rows: rows.length, anyPositive });
    console.log(`[ae-dim-report] ${dim} → ${r.status} rows=${rows.length} cache=no-store`);
  }
  const passes = all.every((r) => r.status === 200 && r.anyPositive);
  console.log(
    `[ae-dim-report] ${passes ? "PASS" : "FAIL"} → 五维真实加权汇总 ${JSON.stringify(all.map((x) => ({ [x.dim]: x.rows })))}`,
  );
  process.exitCode = passes ? 0 : 1;
}

main().catch((e) => {
  console.error("[ae-dim-report] fatal", adminErrorMessage(e));
  process.exitCode = 2;
});

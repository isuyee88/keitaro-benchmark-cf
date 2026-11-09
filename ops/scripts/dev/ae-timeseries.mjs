// ae-timeseries.mjs —— G7b 验收：/api/report/over?bucket=hour|day 时间序列。
// 断言：200 且 rows.length>0、每行含 bucket、clicks 为数值；hour/day 两桶各测一次。
// 纯读；经代理达 workers.dev（大陆直连被拦）。
import { ProxyAgent } from "undici";
import { adminErrorMessage, createAdminSession } from "./admin-session.mjs";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const PROXY = process.env.PROXY_URL ?? "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

const SINCE = process.env.SINCE_ISO || "2026-11-01T00:00:00Z";

async function main() {
  const admin = await createAdminSession({ base: BASE, transport: TXT });
  const all = [];
  for (const bucket of ["hour", "day"]) {
    const r = await admin.fetch(`/api/report/over?bucket=${bucket}&since_iso=${encodeURIComponent(SINCE)}`);
    const b = await r.json();
    const rows = b.rows || [];
    const shaped = rows.every((x) => x.bucket != null && Number.isFinite(Number(x.clicks)));
    all.push({ bucket, status: r.status, rows: rows.length, shaped });
    console.log(`[ae-timeseries] ${bucket} → ${r.status} rows=${rows.length} cache=no-store`);
  }
  const passes = all.every((r) => r.status === 200 && r.rows > 0 && r.shaped);
  console.log(`[ae-timeseries] ${passes ? "PASS" : "FAIL"} → ${JSON.stringify(all)}`);
  process.exitCode = passes ? 0 : 1;
}

main().catch((e) => {
  console.error("[ae-timeseries] fatal", adminErrorMessage(e));
  process.exitCode = 2;
});

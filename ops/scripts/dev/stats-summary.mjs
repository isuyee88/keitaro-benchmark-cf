// stats-summary.mjs —— G7 验收：/api/stats/summary 点击+转化/收入汇总。
// 断言：200 且数值字段齐全（clicks/uniques/conversions/revenue/conversionRate）。
// 纯读；经代理达 workers.dev（大陆直连被拦）。
import { ProxyAgent } from "undici";
import { adminErrorMessage, createAdminSession } from "./admin-session.mjs";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const PROXY = process.env.PROXY_URL ?? "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

const SINCE = process.env.SINCE_ISO || "2026-11-01T00:00:00Z";
const FIELDS = ["clicks", "uniques", "conversions", "rejected", "revenue", "payout", "conversionRate"];

async function main() {
  const admin = await createAdminSession({ base: BASE, transport: TXT });
  const r = await admin.fetch(`/api/stats/summary?since_iso=${encodeURIComponent(SINCE)}`);
  const b = await r.json();
  const missing = FIELDS.filter((f) => !Number.isFinite(b[f]));
  const pass = r.status === 200 && b.ok === true && missing.length === 0;
  console.log(`[stats-summary] ${r.status} fields=${FIELDS.length - missing.length}/${FIELDS.length} cache=no-store`);
  console.log(`[stats-summary] ${pass ? "PASS" : "FAIL"}${missing.length ? ` missing=${missing.join(",")}` : ""}`);
  process.exitCode = pass ? 0 : 1;
}

main().catch((e) => {
  console.error("[stats-summary] fatal", adminErrorMessage(e));
  process.exitCode = 2;
});

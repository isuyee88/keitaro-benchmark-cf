// click-detail.mjs —— G6 验收：/api/admin/clicks 明细 + 复合游标分页。
// 断言：首屏 200 + 白名单字段齐全；第二页游标请求 200 且两页 clickId 不重叠；
// 非法 limit → 400。纯读；经代理达 workers.dev（大陆直连被拦）。
//
// 用法：node ops/scripts/dev/click-detail.mjs [BASE_URL]
import { ProxyAgent } from "undici";

const BASE = process.env.CLICK_BASE || process.argv[2] || "https://keitaro-benchmark-cf.suyee88.workers.dev";
const PROXY = process.env.PROXY_URL || "http://127.0.0.1:7897";
const dispatcher = PROXY ? new ProxyAgent(PROXY) : undefined;
const TXT = dispatcher ? { dispatcher } : {};

const SINCE = process.env.SINCE_ISO || new Date(Date.now() - 30 * 24 * 3600_000).toISOString();
const FIELDS = ["ts", "clickId", "campaignId", "offerId", "isBot", "isUnique"];

async function get(path) {
  const r = await fetch(`${BASE}${path}`, { signal: AbortSignal.timeout(20000), ...TXT });
  return { status: r.status, body: await r.json() };
}

async function main() {
  const q1 = `/api/admin/clicks?limit=2&since_iso=${encodeURIComponent(SINCE)}`;
  const p1 = await get(q1);
  const rows1 = p1.body.rows ?? [];
  const missing = rows1.length ? FIELDS.filter((f) => rows1[0][f] === undefined) : ["no-rows"];

  let p2 = { status: 0, body: {} };
  let overlap = [];
  if (p1.body.next_before) {
    const qs = new URLSearchParams({ limit: "2", since_iso: SINCE, before: p1.body.next_before });
    if (p1.body.next_before_id) qs.set("before_id", p1.body.next_before_id);
    p2 = await get(`/api/admin/clicks?${qs.toString()}`);
    const ids1 = new Set(rows1.map((r) => r.clickId));
    overlap = (p2.body.rows ?? []).filter((r) => ids1.has(r.clickId)).map((r) => r.clickId);
  }

  const bad = await get("/api/admin/clicks?limit=999");
  const pass =
    p1.status === 200 &&
    p1.body.ok === true &&
    missing.length === 0 &&
    (p2.status === 0 || (p2.status === 200 && p2.body.ok === true)) &&
    overlap.length === 0 &&
    bad.status === 400;

  console.log(
    `[click-detail] page1 ${p1.status} rows=${rows1.length} next=${p1.body.next_before ?? "null"}/${p1.body.next_before_id ?? "null"}`,
  );
  console.log(
    `[click-detail] page2 ${p2.status} rows=${(p2.body.rows ?? []).length} overlap=${overlap.join(",") || "none"}`,
  );
  console.log(`[click-detail] bad-limit ${bad.status}`);
  console.log(`[click-detail] ${pass ? "PASS" : "FAIL"}${missing.length ? ` missing=${missing.join(",")}` : ""}`);
  process.exitCode = pass ? 0 : 1;
}

main().catch((e) => {
  console.error("[click-detail] fatal", e.message);
  process.exit(2);
});

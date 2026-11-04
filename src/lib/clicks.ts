// clicks.ts —— G6 点击明细读模型（只读，AE 明细查询）。
// 列布局见 src/lib/ae.ts：index1=campaignId，blob1=clickId，blob2=offerId，…
// 只暴露白名单字段（AE 无 IP/PII 槽位；未知列一律不查）。
// 分页：复合游标 (before timestamp, beforeId clickId) → timestamp DESC, blob1 DESC。
// 只用 timestamp 做游标会在同一秒 >1 行时漏行（timestamp 精度到秒）；clickId 兜底同秒并列。
// 一次多取 1 行判断还有没有下一页。

export interface ClickDetailRow {
  ts: string;
  clickId: string;
  campaignId: string;
  offerId: string;
  flowId: string | null;
  landingId: string | null;
  sourceId: string | null;
  subId: string | null;
  country: string | null;
  device: string | null;
  os: string | null;
  browser: string | null;
  isBot: boolean;
  isUnique: boolean;
}

export interface ClickQuery {
  sql: string;
  params: Record<string, string>;
}

export interface ClickDetailOptions {
  sinceISO: string;
  beforeISO?: string;
  beforeId?: string;
  campaignId?: string;
  offerId?: string;
  country?: string;
  subId?: string;
  limit: number; // 已校验 1..200
}

export function clickDetailQuery(o: ClickDetailOptions): ClickQuery {
  const where = ["timestamp >= $since"];
  const params: Record<string, string> = { since: o.sinceISO };
  if (o.beforeISO && o.beforeId) {
    where.push("(timestamp < $before OR (timestamp = $before AND blob1 < $beforeId))");
    params.before = o.beforeISO;
    params.beforeId = o.beforeId;
  } else if (o.beforeISO) {
    where.push("timestamp < $before");
    params.before = o.beforeISO;
  }
  if (o.campaignId) {
    where.push("index1 = $campaign");
    params.campaign = o.campaignId;
  }
  if (o.offerId) {
    where.push("blob2 = $offer");
    params.offer = o.offerId;
  }
  if (o.country) {
    where.push("blob6 = $country");
    params.country = o.country;
  }
  if (o.subId) {
    where.push("blob13 = $subId");
    params.subId = o.subId;
  }
  const sql = `
SELECT
  timestamp  AS ts,
  blob1      AS clickId,
  index1     AS campaignId,
  blob2      AS offerId,
  blob3      AS flowId,
  blob4      AS landingId,
  blob5      AS sourceId,
  blob13     AS subId,
  blob6      AS country,
  blob7      AS device,
  blob8      AS os,
  blob9      AS browser,
  blob10     AS isBot,
  double1    AS isUnique
FROM events.analyticsEngine."keitaro_click_events"
WHERE ${where.join("\n  AND ")}
ORDER BY timestamp DESC, blob1 DESC
LIMIT ${o.limit + 1}`;
  return { sql, params };
}

export function mapClickRows(rows: Array<Record<string, unknown>>): ClickDetailRow[] {
  return rows.map((r) => ({
    ts: String(r.ts ?? ""),
    clickId: String(r.clickId ?? ""),
    campaignId: String(r.campaignId ?? ""),
    offerId: String(r.offerId ?? ""),
    flowId: r.flowId == null ? null : String(r.flowId),
    landingId: r.landingId == null ? null : String(r.landingId),
    sourceId: r.sourceId == null ? null : String(r.sourceId),
    subId: r.subId == null ? null : String(r.subId),
    country: r.country == null ? null : String(r.country),
    device: r.device == null ? null : String(r.device),
    os: r.os == null ? null : String(r.os),
    browser: r.browser == null ? null : String(r.browser),
    isBot: Number(r.isBot) === 1,
    isUnique: Number(r.isUnique) === 1,
  }));
}

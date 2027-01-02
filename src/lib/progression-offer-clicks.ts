import { PROGRESSION_DATASETS, PROGRESSION_SCHEMA } from "../../shared/progression-contract";
import { aeNumeric as numeric, aeRecord as record } from "./progression-values";
import type { ReportRow } from "./report";

// progression-offer-clicks.ts —— 落地页 after_click 出站点击（blob2='offer_visit', double2=1,
// blob11='after', blob7=actualOfferId）的 Offer 维度只读聚合。
//
// 为什么需要它：
// - 在独立落地页池 + offer_selection='after_click' 模式下，入口点击写进 CLICK AE 时
//   blob2(offerId) 为空字符串（访客尚未点 Offer CTA）；
// - 访客点击落地页 /cta/ 按钮后，事件只写进 PROGRESSION AE（blob7=actualOfferId）；
// - 只过滤 blob11='after' 确保 before_click / 直跳 Offer（CLICK AE 已有 blob2）绝不重复计数。
export const PROGRESSION_OFFER_MAX_GROUPS = 2000;
export const PROGRESSION_OFFER_QUERY_TIMEOUT_MS = 4000;

export type ProgressionDatasetRole = keyof typeof PROGRESSION_DATASETS;

export interface ProgressionOfferQueryOptions {
  untilISO?: string;
  campaignId?: string;
}

export function progressionRoleForEnv(environment?: string): ProgressionDatasetRole {
  return environment === "production" ? "production" : "preview";
}

export function buildProgressionOfferClicksQuery(
  role: ProgressionDatasetRole,
  sinceISO: string,
  opts: ProgressionOfferQueryOptions = {},
): AnalyticsSQLQuery {
  if (!Object.hasOwn(PROGRESSION_DATASETS, role) || !Number.isFinite(Date.parse(sinceISO))) {
    throw new Error("invalid progression offer query context");
  }
  const until = opts.untilISO;
  if (until !== undefined && !Number.isFinite(Date.parse(until))) {
    throw new Error("invalid until");
  }
  const params: Record<string, string> = {
    since: sinceISO,
    schema: PROGRESSION_SCHEMA,
    offerVisit: "offer_visit",
    afterStage: "after",
    probePrefix: "probe:%",
  };
  const where = [
    "timestamp >= $since",
    "blob1 = $schema",
    "blob2 = $offerVisit",
    "double2 = 1",
    "blob11 = $afterStage",
    "blob7 != ''",
    "blob12 NOT LIKE $probePrefix",
  ];
  if (until !== undefined) {
    where.push("timestamp < $until");
    params.until = until;
  }
  if (opts.campaignId) {
    where.push("index1 = $campaignId");
    params.campaignId = opts.campaignId;
  }
  return {
    query: `SELECT blob7 AS progOfferId,
  SUM(double1) AS offerCtaClicks
FROM events.analyticsEngine."${PROGRESSION_DATASETS[role]}"
WHERE ${where.join("\n  AND ")}
GROUP BY blob7
ORDER BY offerCtaClicks DESC, blob7
LIMIT ${PROGRESSION_OFFER_MAX_GROUPS}`,
    params,
  };
}

export function decodeProgressionOfferClicks(value: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (!record(value) || !Array.isArray(value.data)) return out;
  for (const raw of value.data) {
    if (!record(raw)) continue;
    const offerId = raw.progOfferId == null ? "" : String(raw.progOfferId).trim();
    const clicks = numeric(raw.offerCtaClicks);
    if (!offerId || clicks === null || clicks <= 0) continue;
    out.set(offerId, (out.get(offerId) ?? 0) + Math.round(clicks));
  }
  return out;
}

class ProgressionOfferTimeout extends Error {}

/** 查询 PROGRESSION AE 中 after_click 落地页出站 Offer 点击数；绑定缺失/超时/异常时静默返回空 Map。 */
export async function readProgressionOfferClicks(
  sql: AnalyticsSQLBinding | undefined,
  role: ProgressionDatasetRole,
  sinceISO: string,
  opts: ProgressionOfferQueryOptions = {},
): Promise<Map<string, number>> {
  if (typeof sql?.query !== "function") return new Map();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result: unknown = await Promise.race([
      sql.query(buildProgressionOfferClicksQuery(role, sinceISO, opts)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new ProgressionOfferTimeout()), PROGRESSION_OFFER_QUERY_TIMEOUT_MS);
      }),
    ]);
    return decodeProgressionOfferClicks(result);
  } catch {
    return new Map();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function emptyOfferReportRow(offerId: string, clicks: number): ReportRow {
  return {
    campaignId: "",
    offerId,
    flowId: null,
    landingId: null,
    sourceId: null,
    subId: null,
    country: null,
    device: null,
    os: null,
    browser: null,
    clicks,
    uniques: clicks,
    cost: 0,
  };
}

/** 将 after_click 落地页 Offer CTA 点击合并进 Offer 维度点击行（不重复计入直跳或 before_click）。 */
export function mergeProgressionOfferClicks(
  clickRows: ReportRow[],
  offerCtaClicks: ReadonlyMap<string, number>,
): ReportRow[] {
  if (offerCtaClicks.size === 0) return clickRows;
  const seen = new Set<string>();
  const out = clickRows.map((row) => {
    const oid = String(row.offerId ?? "");
    const extra = offerCtaClicks.get(oid);
    if (!extra) return row;
    seen.add(oid);
    return {
      ...row,
      clicks: row.clicks + extra,
      uniques: row.uniques + extra,
    };
  });
  for (const [offerId, clicks] of offerCtaClicks) {
    if (!seen.has(offerId) && clicks > 0) {
      out.push(emptyOfferReportRow(offerId, clicks));
    }
  }
  return out;
}

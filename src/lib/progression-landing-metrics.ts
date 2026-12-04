import { PROGRESSION_DATASETS, PROGRESSION_SCHEMA } from "../../shared/progression-contract";

// progression-landing-metrics.ts —— 落地页维度（blob6）的 LP 指标只读聚合。
// 数据源：PROGRESSION AE（keitaro_progression_events），非 CLICK AE。
// 口径与 docs/progression-metrics.md 一致（LP clicks = offer_visit + fromLanding，
// LP CTR = 100 * LP clicks / LP views）——落地页交付路径已写这两种事件，这里只读聚合，不新增 counter。
// 与 report-progression.ts 的 per-campaign+flow 聚合不同，本查询按 landingId 跨全部 flow/campaign
//（可用 index1 限定 campaign），供前端 Landings 列表读取 LP clicks / LP CTR。
export type ProgressionLandingMetrics = {
  landingId: string;
  /** landing_view 事件数（LP visits）。 */
  lpViews: number;
  /** offer_visit + fromLanding=true 事件数（LP clicks）。 */
  lpClicks: number;
  /** 100 * lpClicks / lpViews；lpViews=0 → null（不伪造 0）。 */
  lpCtr: number | null;
};

export interface ProgressionLandingRow {
  landingId: string;
  lpViews: number;
  lpClicks: number;
  lpCtr: number | null;
}

export interface ProgressionLandingQueryOptions {
  untilISO?: string;
  campaignId?: string;
  limit?: number;
}

/** Analytics SQL 只支持字面量 LIMIT；这里用固定上限避免捏造方言函数。 */
export const PROGRESSION_LANDING_MAX_GROUPS = 2000;

type DatasetRole = keyof typeof PROGRESSION_DATASETS;

/** 固定 schema/time/Campaign 边界的按-landing 聚合；白名单映射，无输入拼接。 */
export function buildProgressionLandingQuery(
  role: DatasetRole,
  sinceISO: string,
  opts: ProgressionLandingQueryOptions = {},
): AnalyticsSQLQuery {
  if (!Object.hasOwn(PROGRESSION_DATASETS, role) || !Number.isFinite(Date.parse(sinceISO)))
    throw new Error("invalid progression landing query context");
  const until = opts.untilISO;
  if (until !== undefined && !Number.isFinite(Date.parse(until))) throw new Error("invalid until");
  const params: Record<string, string> = {
    since: sinceISO,
    schema: PROGRESSION_SCHEMA,
    landing: "landing_view",
    offer: "offer_visit",
    probePrefix: "probe:%",
  };
  const where = [
    "timestamp >= $since",
    `blob1 = $schema`,
    `blob12 NOT LIKE $probePrefix`,
    `(blob2 = $landing OR blob2 = $offer)`,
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
    query: `SELECT blob6 AS landingId,
  SUM(CASE WHEN blob2 = $landing THEN 1 ELSE 0 END) AS lpViews,
  SUM(CASE WHEN blob2 = $offer AND double2 = 1 THEN 1 ELSE 0 END) AS lpClicks
FROM events.analyticsEngine."${PROGRESSION_DATASETS[role]}"
WHERE ${where.join("\n  AND ")}
GROUP BY blob6
ORDER BY lpViews DESC, blob6
LIMIT ${PROGRESSION_LANDING_MAX_GROUPS}`,
    params,
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function numeric(value: unknown): number | null {
  if (
    typeof value !== "number" &&
    (typeof value !== "string" || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(value))
  )
    return null;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 && number <= Number.MAX_SAFE_INTEGER ? number : null;
}

/** 校验 AGENT 响应结构并派生 lpCtr；缺失/畸形响应按行丢弃，成功行必然完整。 */
export function decodeProgressionLandingRows(value: unknown): ProgressionLandingRow[] {
  if (!record(value) || !Array.isArray(value.data) || !record(value.statistics)) return [];
  const out: ProgressionLandingRow[] = [];
  for (const raw of value.data) {
    if (!record(raw)) continue;
    const lpViews = numeric(raw.lpViews);
    const lpClicks = numeric(raw.lpClicks);
    if (raw.landingId === undefined || raw.landingId === null || lpViews === null || lpClicks === null) continue;
    const landingId = String(raw.landingId);
    if (landingId === "") continue;
    // Repeat CTA observations keep lpClicks <= lpViews? No: a single view can produce several
    // CTA clicks, so LP CTR may legitimately exceed 100% (same semantics as progression-report).
    const lpCtr = lpViews === 0 ? null : (100 * lpClicks) / lpViews;
    if (lpCtr !== null && !Number.isFinite(lpCtr)) continue;
    out.push({ landingId, lpViews, lpClicks, lpCtr });
  }
  return out;
}

export const PROGRESSION_LANDING_QUERY_TIMEOUT_MS = 4000;

class ProgressionLandingTimeout extends Error {}

/** 单条绑定 SELECT；不重试/不写/不限流（由路由承担限流与鉴权）。 */
export async function readProgressionLandingMetrics(
  sql: AnalyticsSQLBinding | undefined,
  role: DatasetRole,
  sinceISO: string,
  opts: ProgressionLandingQueryOptions = {},
): Promise<{
  queryState: "ready" | "unavailable";
  reason: "binding_missing" | "invalid_response" | "query_failed" | "timeout" | null;
  rows: ProgressionLandingRow[];
}> {
  if (typeof sql?.query !== "function") return { queryState: "unavailable", reason: "binding_missing", rows: [] };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result: unknown = await Promise.race([
      sql.query(buildProgressionLandingQuery(role, sinceISO, opts)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new ProgressionLandingTimeout()), PROGRESSION_LANDING_QUERY_TIMEOUT_MS);
      }),
    ]);
    if (!record(result) || !Array.isArray(result.data) || !record(result.statistics))
      return { queryState: "unavailable", reason: "invalid_response", rows: [] };
    return { queryState: "ready", reason: null, rows: decodeProgressionLandingRows(result) };
  } catch (error) {
    return {
      queryState: "unavailable",
      reason: error instanceof ProgressionLandingTimeout ? "timeout" : "query_failed",
      rows: [],
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

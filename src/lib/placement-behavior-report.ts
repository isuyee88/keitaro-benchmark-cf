/**
 * placement-behavior-report.ts —— 将 D1 `placement_stats` 的落地页行为遥测（停留时长、浏览深度、
 * Offer 触达、有效交互、LP 点击、缩放率）按报表维度合并到 `/api/report/over` 分组行。
 */
import { queryAll, type DbLike } from "../infra/db";
import type { GroupedRow, ReportFilters, ReportRow } from "./report";

export interface PlacementBehaviorMetrics {
  avgDwellMs?: number;
  avgScrollPct?: number;
  scrollOffer1Rate?: number;
  interactiveRate?: number;
  lpClicks?: number;
  lpCtr?: number;
  zoomRate?: number;
  behaviorSamples?: number;
}

const BEHAVIOR_SUPPORTED_DIMS = new Set(["campaignId", "subId1", "subId2"]);

function canAttachBehavior(dims: readonly string[]): boolean {
  if (dims.length === 1 && dims[0] === "landingId") return true;
  return dims.length > 0 && dims.includes("campaignId") && dims.every((d) => BEHAVIOR_SUPPORTED_DIMS.has(d));
}

function ratio4(num: number, denom: number): number {
  return denom > 0 ? Math.round((num / denom) * 10_000) / 10_000 : 0;
}

interface RawBehaviorRow {
  group_key: string;
  site_id: string;
  denom: number;
  dwell_ms: number;
  interactive: number;
  offer1: number;
  lp_clicks: number;
  scroll_pct: number;
  zoom_visitors: number;
}

function toBehaviorMetrics(r: RawBehaviorRow, denom: number): PlacementBehaviorMetrics {
  const n = (v: unknown) => Number(v) || 0;
  return {
    avgDwellMs: Math.round(n(r.dwell_ms) / denom),
    avgScrollPct: ratio4(n(r.scroll_pct) / 100, denom),
    scrollOffer1Rate: ratio4(n(r.offer1), denom),
    interactiveRate: ratio4(n(r.interactive), denom),
    lpClicks: Math.round(n(r.lp_clicks)),
    lpCtr: ratio4(n(r.lp_clicks), denom),
    zoomRate: ratio4(n(r.zoom_visitors), denom),
    behaviorSamples: denom,
  };
}

const LANDING_CAMPAIGN_MAP_SQL = `(
  SELECT DISTINCT CAST(f.campaign_id AS TEXT) AS campaign_id, CAST(flp.landing_id AS TEXT) AS landing_id
    FROM flows f
    JOIN flow_landing_pool flp ON flp.flow_id = f.id
   WHERE f.archived_at IS NULL AND f.campaign_id IS NOT NULL
  UNION
  SELECT DISTINCT CAST(f.campaign_id AS TEXT) AS campaign_id, CAST(f.landing_id AS TEXT) AS landing_id
    FROM flows f
   WHERE f.archived_at IS NULL AND f.campaign_id IS NOT NULL AND f.landing_id IS NOT NULL AND f.landing_id != ''
)`;

/** 按 campaignId 或 landingId 聚合 D1 `placement_stats` 行为遥测，供工作台与报表共用。 */
export async function loadPlacementBehaviorByDimension(
  db: DbLike | undefined,
  dim: "campaignId" | "landingId",
  campaignId?: string,
): Promise<Map<string, PlacementBehaviorMetrics>> {
  const out = new Map<string, PlacementBehaviorMetrics>();
  if (!db) return out;
  const whereSql = campaignId ? "WHERE ps.campaign_id = ?" : "";
  const params = campaignId ? [campaignId] : [];
  const sql =
    dim === "landingId"
      ? `SELECT lcm.landing_id AS group_key, '' AS site_id,
                SUM(CASE WHEN ps.unique_clicks > 0 THEN ps.unique_clicks ELSE ps.clicks END) AS denom,
                SUM(ps.total_active_dwell_ms) AS dwell_ms,
                SUM(ps.interactive_visitors) AS interactive,
                SUM(ps.scroll_to_offer1_count) AS offer1,
                SUM(ps.lp_clicks) AS lp_clicks,
                SUM(ps.total_max_scroll_pct) AS scroll_pct,
                SUM(ps.zoom_visitors) AS zoom_visitors
           FROM placement_stats ps
           JOIN ${LANDING_CAMPAIGN_MAP_SQL} lcm ON lcm.campaign_id = ps.campaign_id
          ${whereSql}
          GROUP BY lcm.landing_id`
      : `SELECT ps.campaign_id AS group_key, '' AS site_id,
                SUM(CASE WHEN ps.unique_clicks > 0 THEN ps.unique_clicks ELSE ps.clicks END) AS denom,
                SUM(ps.total_active_dwell_ms) AS dwell_ms,
                SUM(ps.interactive_visitors) AS interactive,
                SUM(ps.scroll_to_offer1_count) AS offer1,
                SUM(ps.lp_clicks) AS lp_clicks,
                SUM(ps.total_max_scroll_pct) AS scroll_pct,
                SUM(ps.zoom_visitors) AS zoom_visitors
           FROM placement_stats ps
          ${whereSql}
          GROUP BY ps.campaign_id`;
  try {
    const rows = await queryAll<RawBehaviorRow>(db, sql, params);
    for (const r of rows) {
      const denom = Number(r.denom) || 0;
      if (denom <= 0 || !r.group_key) continue;
      out.set(String(r.group_key), toBehaviorMetrics(r, denom));
    }
  } catch {
    // 兼容未迁移测试库或缺失表时静默降级，不影响主报表返回。
  }
  return out;
}

async function queryCampaignSiteBehavior(
  db: DbLike,
  dims: readonly string[],
  filters: ReportFilters,
): Promise<Map<string, PlacementBehaviorMetrics>> {
  const out = new Map<string, PlacementBehaviorMetrics>();
  const groupBySite = dims.includes("subId1") || dims.includes("subId2");
  const whereSql = filters.campaignId ? "WHERE campaign_id = ?" : "";
  const params = filters.campaignId ? [filters.campaignId] : [];
  const groupSql = groupBySite ? "GROUP BY campaign_id, site_id" : "GROUP BY campaign_id";
  const siteSelect = groupBySite ? "site_id" : "'' AS site_id";
  try {
    const rows = await queryAll<RawBehaviorRow>(
      db,
      `SELECT campaign_id AS group_key, ${siteSelect},
              SUM(CASE WHEN unique_clicks > 0 THEN unique_clicks ELSE clicks END) AS denom,
              SUM(total_active_dwell_ms) AS dwell_ms,
              SUM(interactive_visitors) AS interactive,
              SUM(scroll_to_offer1_count) AS offer1,
              SUM(lp_clicks) AS lp_clicks,
              SUM(total_max_scroll_pct) AS scroll_pct,
              SUM(zoom_visitors) AS zoom_visitors
         FROM placement_stats
        ${whereSql}
        ${groupSql}`,
      params,
    );
    for (const r of rows) {
      const denom = Number(r.denom) || 0;
      if (denom <= 0) continue;
      const values = dims.map((d) => (d === "campaignId" ? String(r.group_key) : String(r.site_id)));
      out.set(JSON.stringify(values), toBehaviorMetrics(r, denom));
    }
  } catch {
    // 兼容未迁移测试库或缺失表时静默降级，不影响主报表返回。
  }
  return out;
}

/** 查询 D1 `placement_stats` 并按请求 `dims` 聚合行为指标，返回 `JSON.stringify(values)` → 指标映射。 */
export async function loadPlacementBehaviorGrouped(
  db: DbLike | undefined,
  dims: readonly string[],
  filters: ReportFilters = {},
): Promise<Map<string, PlacementBehaviorMetrics>> {
  if (!db || !canAttachBehavior(dims)) return new Map();
  if (dims.length === 1 && dims[0] === "landingId") {
    const byLanding = await loadPlacementBehaviorByDimension(db, "landingId", filters.campaignId);
    return new Map([...byLanding].map(([landingId, metrics]) => [JSON.stringify([landingId]), metrics]));
  }
  return queryCampaignSiteBehavior(db, dims, filters);
}

/** 将行为指标映射合并进 `/api/report/over` 分组行（只附加已有行，不新增孤立行）。 */
export function mergeBehaviorIntoGroupedRows(
  rows: GroupedRow[],
  behaviorByKey: ReadonlyMap<string, PlacementBehaviorMetrics>,
): GroupedRow[] {
  if (behaviorByKey.size === 0 || rows.length === 0) return rows;
  return rows.map((row) => {
    const metrics = behaviorByKey.get(JSON.stringify(row.values));
    return metrics ? { ...row, ...metrics } : row;
  });
}

/** 将行为指标合并进单维度工作台行（Campaigns / Landings），保留已有字段不覆盖非空 progression 指标。 */
export function mergeBehaviorIntoDimensionRows(
  rows: ReportRow[],
  behaviorByKey: ReadonlyMap<string, PlacementBehaviorMetrics>,
  dim: "campaignId" | "landingId",
): ReportRow[] {
  if (behaviorByKey.size === 0 || rows.length === 0) return rows;
  return rows.map((row) => {
    const key = String(row[dim] ?? "");
    const metrics = behaviorByKey.get(key);
    return metrics ? { ...row, ...metrics } : row;
  });
}
